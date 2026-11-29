import { inArray } from "drizzle-orm";
import {
  parseWebhookEvent,
  verifyWebhookSignature,
} from "@/lib/billing/efipay";
import { markOrderPaidByCheckout } from "@/lib/agent/payments/link";
import { applyCharge, setPlan } from "@/lib/billing/subscription";
import type { DB } from "@/lib/db/client";
import { billingCheckouts } from "@/lib/db/schema";

export async function handleEfipayWebhook(
  db: DB,
  rawBody: string,
  signature: string | null,
  webhookToken: string,
): Promise<{ status: number }> {
  if (!verifyWebhookSignature(rawBody, signature, webhookToken))
    return { status: 401 };
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { status: 400 };
  }
  const event = parseWebhookEvent(payload);
  if (!event || !event.approved) return { status: 200 };

  // Extract amount from nested or flat payload
  let amount: number | undefined;
  const p = payload as Record<string, unknown>;
  if (typeof p.transaction === "object" && p.transaction !== null) {
    const tx = p.transaction as Record<string, unknown>;
    amount = typeof tx.amount === "number" ? tx.amount : undefined;
  } else {
    amount = typeof p.amount === "number" ? p.amount : undefined;
  }

  // Try to mark order as paid first
  if (event.candidateIds.length > 0) {
    const orderMatched = await markOrderPaidByCheckout(db, event.candidateIds, amount);
    if (orderMatched) return { status: 200 };
  }

  // Try to find checkout by any of the candidate IDs (subscription path)
  let checkout: typeof billingCheckouts.$inferSelect | undefined;
  if (event.candidateIds.length > 0) {
    const results = await db
      .select()
      .from(billingCheckouts)
      .where(inArray(billingCheckouts.id, event.candidateIds));
    checkout = results[0];
  }

  if (!checkout) return { status: 200 }; // ack para evitar reintentos eternos

  // Pago menor al del checkout: no se activa nada, queda en el log para revisarlo.
  if (amount !== undefined && checkout.amountCop != null && amount < checkout.amountCop) {
    console.error(
      `[efipay-webhook] checkout ${checkout.id} (org ${checkout.orgId}): aprobado ${amount} < esperado ${checkout.amountCop}; no se activó la suscripción`,
    );
    return { status: 200 };
  }

  const chargeId = `efipay_${event.chargeId}`;

  if (checkout.kind === "upgrade") {
    await setPlan(db, {
      orgId: checkout.orgId,
      planId: checkout.planId,
      chargeId,
      source: "efipay",
      amountCop: amount,
    });
  } else {
    await applyCharge(db, {
      orgId: checkout.orgId,
      chargeId,
      source: "efipay",
      amountCop: amount,
      planId: checkout.planId,
    });
  }

  return { status: 200 };
}
