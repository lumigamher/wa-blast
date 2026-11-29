import { eq } from "drizzle-orm";
import { PLANS, type PlanId } from "@/lib/billing/plans";
import type { DB } from "@/lib/db/client";
import { subscriptionCharges, subscriptions } from "@/lib/db/schema";

const DAY_MS = 24 * 60 * 60 * 1000;
export const PERIOD_DAYS = 30;

export type SubscriptionState = {
  status: "none" | "active" | "expired" | "suspended";
  planId: PlanId;
  paidUntil: Date | null;
};

export async function getSubscription(
  db: DB,
  orgId: string,
): Promise<SubscriptionState> {
  const row = (
    await db.select().from(subscriptions).where(eq(subscriptions.orgId, orgId))
  )[0];
  const planId: PlanId = row?.planId ?? "esencial";
  if (!row) return { status: "none", planId, paidUntil: null };
  if (row.status === "suspended")
    return { status: "suspended", planId, paidUntil: row.paidUntil };
  if (!row.paidUntil) return { status: "none", planId, paidUntil: null };
  return row.paidUntil.getTime() > Date.now()
    ? { status: "active", planId, paidUntil: row.paidUntil }
    : { status: "expired", planId, paidUntil: row.paidUntil };
}

/**
 * Cambia el plan sin tocar el período (upgrades inmediatos ya cobrados).
 * Registra el cargo de prorrateo de forma idempotente. El cargo y el cambio van en una
 * sola transacción: no puede quedar el cargo registrado sin el plan.
 */
export async function setPlan(
  db: DB,
  input: {
    orgId: string;
    planId: PlanId;
    chargeId: string;
    source: "efipay" | "manual";
    amountCop?: number;
  },
): Promise<{ applied: boolean }> {
  const now = new Date();
  return db.transaction((tx) => {
    const inserted = tx
      .insert(subscriptionCharges)
      .values({
        id: input.chargeId,
        orgId: input.orgId,
        amountCop: input.amountCop ?? null,
        source: input.source,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning()
      .all();
    if (inserted.length === 0) return { applied: false };

    tx.update(subscriptions)
      .set({ planId: input.planId, updatedAt: now })
      .where(eq(subscriptions.orgId, input.orgId))
      .run();
    return { applied: true };
  });
}

export async function hasActiveSubscription(
  db: DB,
  orgId: string,
): Promise<boolean> {
  return (await getSubscription(db, orgId)).status === "active";
}

export async function applyCharge(
  db: DB,
  input: {
    orgId: string;
    chargeId: string;
    source: "efipay" | "manual";
    amountCop?: number;
    days?: number;
    planId?: PlanId;
  },
): Promise<{ applied: boolean; paidUntil: Date }> {
  const days = input.days ?? PERIOD_DAYS;
  const now = new Date();

  // Todo en una transacción: cargo + período + plan se aplican juntos o no se aplican.
  return db.transaction((tx) => {
    const existing = tx.select().from(subscriptions).where(eq(subscriptions.orgId, input.orgId)).get();

    const inserted = tx
      .insert(subscriptionCharges)
      .values({
        id: input.chargeId,
        orgId: input.orgId,
        amountCop: input.amountCop ?? null,
        source: input.source,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning()
      .all();

    if (inserted.length === 0) {
      // El cargo ya estaba aplicado: se devuelve el período que hay.
      return { applied: false, paidUntil: existing?.paidUntil ?? now };
    }

    const vigente = !!existing?.paidUntil && existing.paidUntil.getTime() > now.getTime();
    const base = vigente && existing?.paidUntil ? existing.paidUntil : now;
    const paidUntil = new Date(base.getTime() + days * DAY_MS);

    // Un checkout viejo no baja de plan: si el plan vigente es mayor, se suman los días y se conserva.
    let planId = input.planId;
    if (planId && vigente && existing && PLANS[existing.planId].order > PLANS[planId].order) planId = existing.planId;

    tx.insert(subscriptions)
      .values({
        orgId: input.orgId,
        status: "active",
        paidUntil,
        updatedAt: now,
        ...(planId ? { planId } : {}),
      })
      .onConflictDoUpdate({
        target: subscriptions.orgId,
        set: {
          status: "active",
          paidUntil,
          updatedAt: now,
          ...(planId ? { planId } : {}),
        },
      })
      .run();

    const stored = tx.select().from(subscriptions).where(eq(subscriptions.orgId, input.orgId)).get();
    return { applied: true, paidUntil: stored?.paidUntil ?? paidUntil };
  });
}

export async function setSuspended(
  db: DB,
  orgId: string,
  suspended: boolean,
): Promise<void> {
  const now = new Date();
  await db
    .insert(subscriptions)
    .values({
      orgId,
      status: suspended ? "suspended" : "active",
      paidUntil: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: subscriptions.orgId,
      set: { status: suspended ? "suspended" : "active", updatedAt: now },
    });
}
