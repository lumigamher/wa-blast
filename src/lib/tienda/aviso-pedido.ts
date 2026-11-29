import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, desc, eq, isNull, ne, or } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { contacts, conversationNotes, conversations, messages, orders } from "@/lib/db/schema";
import { sendTemplate, sendText } from "@/lib/meta/client";
import { recipientFrom } from "@/lib/meta/recipient";
import { getOrgSettings } from "@/lib/org/settings";
import { recordOutboundText } from "@/lib/agent/tools/builtin/_record-outbound";
import { cop, textoPagoRecibido } from "./mensajes";
import { PLANTILLA_PEDIDO_PAGADO } from "./plantillas";

// Aviso de Medusa a Lula cuando un pedido de la tienda queda pagado.
// Medusa manda: la org, el pedido y la conversación salen de la fila de Lula,
// nunca del cuerpo del aviso.

export type AvisoPedido = {
  orderId: string;
  displayId: number;
  cartId: string;
  total: number;
  metadata: Record<string, unknown>;
};

const ADMIN_PEDIDOS = "https://admin.luladev.com/app/orders";
const VENTANA_MS = 24 * 60 * 60 * 1000;
const AUTOR = "Lula";
const NOTA_SIN_CONFIRMAR = "No se pudo confirmar por WhatsApp: el correo de Medusa ya le llegó";

type Pedido = typeof orders.$inferSelect;

/** `firma` es el HMAC-SHA256 en hex del cuerpo crudo con el secreto compartido. */
export function firmaValida(cuerpo: string, firma: string | null, secreto: string): boolean {
  if (!firma) return false;
  const esperada = Buffer.from(createHmac("sha256", secreto).update(cuerpo).digest("hex"), "utf8");
  const recibida = Buffer.from(firma.trim().toLowerCase(), "utf8");
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
}

export async function atenderAvisoPedido(db: DB, aviso: AvisoPedido): Promise<{ status: 200 | 404 }> {
  const pedidoId = aviso.metadata.lula_pedido_id;
  if (typeof pedidoId !== "string" || !pedidoId) return { status: 404 };

  const [p] = await db.select().from(orders).where(eq(orders.id, pedidoId));
  if (!p || !p.medusaCartId || p.medusaCartId !== aviso.cartId) return { status: 404 };
  if (p.status === "pagado" && p.medusaOrderId === aviso.orderId) return { status: 200 };

  // Update condicionado: si llegan dos avisos a la vez, solo uno gana y confirma.
  const ganados = await db
    .update(orders)
    .set({
      status: "pagado",
      medusaOrderId: aviso.orderId,
      medusaDisplayId: aviso.displayId,
      medusaOrderUrl: `${ADMIN_PEDIDOS}/${aviso.orderId}`,
    })
    .where(
      and(
        eq(orders.id, p.id),
        or(ne(orders.status, "pagado"), isNull(orders.medusaOrderId), ne(orders.medusaOrderId, aviso.orderId)),
      ),
    )
    .returning({ id: orders.id });
  if (ganados.length === 0) return { status: 200 };

  // Lo que pase de aquí en adelante nunca cambia el 200: el pago ya quedó registrado.
  try {
    if (p.conversationId && aviso.total !== p.totalCop)
      await nota(db, p, `Medusa cobró ${cop(aviso.total)} y Lula tenía ${cop(p.totalCop)}`);
    await confirmar(db, p, aviso);
  } catch (e) {
    console.error("[tienda-pedido] no se pudo confirmar el pago", p.id, e);
  }
  return { status: 200 };
}

async function confirmar(db: DB, p: Pedido, aviso: AvisoPedido): Promise<void> {
  if (!p.conversationId) return;
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, p.conversationId), eq(conversations.orgId, p.orgId)));
  if (!conv) return;

  try {
    if (!conv.phone && !conv.bsuid) {
      await nota(db, p, NOTA_SIN_CONFIRMAR);
      return;
    }
    const nombre = await primerNombre(db, p, conv.contactId);
    const settings = await getOrgSettings(db, p.orgId);
    const to = recipientFrom(conv);

    if (await ventanaAbierta(db, p.orgId, conv.id)) {
      const body = textoPagoRecibido(nombre, aviso.total, aviso.displayId);
      const r = await sendText(settings, { to, body });
      const wamid = "error" in r ? null : r.wamid;
      await recordOutboundText(db, { orgId: p.orgId, conversationId: conv.id, wamid, body });
      if (!wamid) await nota(db, p, NOTA_SIN_CONFIRMAR);
      return;
    }

    const params = [nombre, cop(aviso.total), String(aviso.displayId)];
    const r = await sendTemplate(settings, {
      to,
      templateName: PLANTILLA_PEDIDO_PAGADO,
      language: "es",
      components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }],
    });
    const wamid = "error" in r ? null : r.wamid;
    await recordOutboundText(db, {
      orgId: p.orgId,
      conversationId: conv.id,
      wamid,
      type: "template",
      body: `Hola ${params[0]}, recibimos tu pago de ${params[1]}. Tu pedido en luladev es el #${params[2]} y ya lo estamos alistando.`,
    });
    if (!wamid) await nota(db, p, NOTA_SIN_CONFIRMAR);
  } catch (e) {
    await nota(db, p, NOTA_SIN_CONFIRMAR).catch(() => {});
    throw e;
  }
}

/** La ventana de 24 h de Meta se cuenta desde el último mensaje que escribió el cliente. */
async function ventanaAbierta(db: DB, orgId: string, conversationId: string): Promise<boolean> {
  const [ultimo] = await db
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(eq(messages.conversationId, conversationId), eq(messages.orgId, orgId), eq(messages.direction, "in")),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  return !!ultimo && Date.now() - ultimo.createdAt.getTime() < VENTANA_MS;
}

/** Primer nombre del cliente: el que dio al cobrar, si no el del contacto. */
async function primerNombre(db: DB, p: Pedido, contactoConv: string | null): Promise<string> {
  const primero = (s: unknown) => (typeof s === "string" ? (s.trim().split(/\s+/)[0] ?? "") : "");
  try {
    const dir = p.shippingAddressJson ? (JSON.parse(p.shippingAddressJson) as { nombre?: unknown }) : null;
    const n = primero(dir?.nombre);
    if (n) return n;
  } catch {
    // JSON dañado: se sigue con el contacto.
  }
  const contactoId = p.contactId ?? contactoConv;
  if (contactoId) {
    const [c] = await db
      .select({ name: contacts.name })
      .from(contacts)
      .where(and(eq(contacts.id, contactoId), eq(contacts.orgId, p.orgId)));
    const n = primero(c?.name);
    if (n) return n;
  }
  return "cliente";
}

async function nota(db: DB, p: Pedido, body: string): Promise<void> {
  if (!p.conversationId) return;
  await db.insert(conversationNotes).values({
    id: randomUUID(),
    orgId: p.orgId,
    conversationId: p.conversationId,
    authorUserId: null,
    authorName: AUTOR,
    body,
    createdAt: new Date(),
  });
}
