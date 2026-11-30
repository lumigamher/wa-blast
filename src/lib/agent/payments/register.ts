import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { messages, orders } from "@/lib/db/schema";
import { addNote } from "@/lib/inbox/notes";

export async function lastInboundMediaId(
  db: DB,
  conversationId: string,
): Promise<string | null> {
  const row = (
    await db
      .select({ mediaId: messages.mediaId })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversationId),
          eq(messages.direction, "in"),
          isNotNull(messages.mediaId),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(1)
  )[0];
  return row?.mediaId ?? null;
}

export async function registrarPago(
  db: DB,
  input: { orgId: string; conversationId: string; orderId?: string; medioDePago: string },
): Promise<{ ok: true; orderId: string; porVerificar: true } | { ok: false; error: string }> {
  // El orderId lo pone el LLM (o sea el cliente final): solo vale si el pedido es de
  // esta org Y de esta conversación; si no, se trata como si no existiera.
  const o = (
    await db
      .select({ id: orders.id, status: orders.status, numero: orders.numero })
      .from(orders)
      .where(
        and(
          eq(orders.orgId, input.orgId),
          eq(orders.conversationId, input.conversationId),
          ...(input.orderId ? [eq(orders.id, input.orderId)] : [inArray(orders.status, ["pendiente", "confirmado"])]),
        ),
      )
      .orderBy(desc(orders.createdAt))
      .limit(1)
  )[0];
  if (!o) return { ok: false, error: "No hay un pedido pendiente en esta conversación" };
  const orderId = o.id;
  if (o.status === "pagado") return { ok: false, error: "Ese pedido ya está pagado" };
  if (o.status === "cancelado") return { ok: false, error: "Ese pedido está cancelado" };
  const comprobanteMediaId = await lastInboundMediaId(db, input.conversationId);
  // AG-8: que el cliente diga que pagó no prueba nada (comprobante falso, viejo o de
  // otro pedido). El pedido queda confirmado y "por verificar": una persona revisa el
  // comprobante y lo marca pagado desde Pedidos.
  await db
    .update(orders)
    .set({
      status: "confirmado",
      paymentMethod: input.medioDePago,
      comprobanteMediaId,
      pagoReportadoAt: new Date(),
    })
    .where(and(eq(orders.id, orderId), eq(orders.orgId, input.orgId), eq(orders.conversationId, input.conversationId)));
  const numero = o.numero != null ? ` #${o.numero}` : "";
  await addNote(db, input.orgId, {
    conversationId: input.conversationId,
    authorUserId: null,
    authorName: "Agente IA",
    body: `El cliente reportó el pago del pedido${numero} por ${input.medioDePago}${comprobanteMediaId ? " y mandó comprobante" : ", sin comprobante"}. Revísalo y márcalo pagado en Pedidos.`,
  });
  return { ok: true, orderId, porVerificar: true };
}
