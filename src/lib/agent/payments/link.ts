import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { createCheckout, efipayCredsFromEnv } from "@/lib/billing/efipay";
import type { DB } from "@/lib/db/client";
import { orderPayments, orders } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { notaDePedido } from "./nota";
import { totalACobrar } from "./total";

// El link de Efipay del flujo viejo se reutiliza mientras no pase este tiempo.
const VIDA_LINK_MS = 12 * 60 * 60 * 1000;
const cop = (n: number) => `$${new Intl.NumberFormat("es-CO").format(n)}`;

export async function generarLinkPago(
  db: DB,
  input: { orgId: string; conversationId: string; orderId?: string },
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const order = input.orderId
    ? (
        await db
          .select()
          .from(orders)
          .where(and(eq(orders.id, input.orderId), eq(orders.orgId, input.orgId), eq(orders.conversationId, input.conversationId)))
      )[0]
    : (
        await db
          .select()
          .from(orders)
          .where(and(eq(orders.orgId, input.orgId), eq(orders.conversationId, input.conversationId), eq(orders.status, "pendiente")))
          .orderBy(desc(orders.createdAt))
          .limit(1)
      )[0];
  if (!order) return { ok: false, error: "No hay un pedido para cobrar" };
  if (order.status === "pagado") return { ok: false, error: "Este pedido ya está pagado" };
  if (order.status === "cancelado") return { ok: false, error: "Este pedido está cancelado" };
  if (order.medusaCartId) return { ok: false, error: "Este pedido se cobra en la tienda; usa el link de la tienda" };

  // Total = productos + envío cotizado (si hay). Nunca una cifra que venga del modelo.
  const { totalCop } = totalACobrar(order);

  // Link vivo del mismo monto: se reutiliza, no se abre otro checkout.
  if (order.linkPagoUrl && order.linkPagoVenceAt && order.linkPagoVenceAt.getTime() > Date.now()) {
    const previos = await db
      .select({ amountCop: orderPayments.amountCop })
      .from(orderPayments)
      .where(eq(orderPayments.orderId, order.id));
    if (previos.some((x) => x.amountCop === totalCop)) return { ok: true, url: order.linkPagoUrl };
  }

  const creds = efipayCredsFromEnv();
  if (!creds) return { ok: false, error: "Pagos en línea no configurados" };

  const base = env.PUBLIC_BASE_URL ?? env.BETTER_AUTH_URL;
  try {
    const res = await createCheckout(creds, {
      amountCop: totalCop,
      description: `Pedido ${order.id.slice(0, 8)}`,
      webhookUrl: `${base}/api/webhook/efipay`,
      returnUrl: `${base}/pago-recibido`,
      reference: order.id,
    });
    await db.insert(orderPayments).values({ id: res.transactionId, orgId: input.orgId, orderId: order.id, amountCop: totalCop, createdAt: new Date() });
    await db
      .update(orders)
      .set({ linkPagoUrl: res.checkoutUrl, linkPagoVenceAt: new Date(Date.now() + VIDA_LINK_MS) })
      .where(eq(orders.id, order.id));
    return { ok: true, url: res.checkoutUrl };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Error creando el link" };
  }
}

/**
 * Marca pagado el pedido de un checkout aprobado. Devuelve true si el checkout era de un
 * pedido (aunque no se haya marcado), para que el webhook no lo trate como suscripción.
 * `montoAprobado` es lo que Efipay dice que cobró; se compara con lo esperado del checkout.
 */
export async function markOrderPaidByCheckout(db: DB, candidateIds: string[], montoAprobado?: number): Promise<boolean> {
  for (const id of candidateIds) {
    const op = (await db.select().from(orderPayments).where(eq(orderPayments.id, id)))[0];
    if (!op) continue;
    const order = (await db.select().from(orders).where(eq(orders.id, op.orderId)))[0];
    if (!order) return true;

    // Pago menor a lo esperado: no se marca, se deja nota.
    if (montoAprobado !== undefined && montoAprobado < op.amountCop) {
      await notaDePedido(db, order, `Efipay aprobó ${cop(montoAprobado)} y se esperaban ${cop(op.amountCop)}. El pedido no se marcó pagado; revisa.`).catch(() => {});
      return true;
    }

    const sinMonto = montoAprobado === undefined;
    const avisoSinMonto = "Efipay aprobó el pago sin informar el monto; no se pudo verificar contra el pedido. Revisa.";

    // Pendiente o confirmado: pasa a pagado; el medio de pago solo se llena si venía vacío.
    const ganados = await db
      .update(orders)
      .set({ status: "pagado", paymentMethod: sql`coalesce(${orders.paymentMethod}, 'EfiPay')` })
      .where(and(eq(orders.id, order.id), inArray(orders.status, ["pendiente", "confirmado"])))
      .returning({ id: orders.id });
    if (ganados.length > 0) {
      if (sinMonto) await notaDePedido(db, order, avisoSinMonto).catch(() => {});
      return true;
    }

    // Cancelado: solo se reactiva si el monto cuadra, y con nota para que alguien lo revise.
    const [actual] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, order.id));
    if (actual?.status === "cancelado") {
      if (!sinMonto) {
        const rev = await db
          .update(orders)
          .set({ status: "pagado", paymentMethod: sql`coalesce(${orders.paymentMethod}, 'EfiPay')` })
          .where(and(eq(orders.id, order.id), eq(orders.status, "cancelado")))
          .returning({ id: orders.id });
        if (rev.length > 0) await notaDePedido(db, order, "Pago recibido después de cancelar; revisa").catch(() => {});
      } else {
        await notaDePedido(db, order, "Pago recibido después de cancelar, sin monto verificable: el pedido sigue cancelado; revisa.").catch(() => {});
      }
    }
    // Ya pagado: el aviso repetido no cambia nada.
    return true;
  }
  return false;
}
