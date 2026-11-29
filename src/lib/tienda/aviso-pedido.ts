import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { contacts, conversationNotes, conversations, messages, orders } from "@/lib/db/schema";
import { sendTemplate, sendText } from "@/lib/meta/client";
import { recipientFrom } from "@/lib/meta/recipient";
import { getOrgSettings } from "@/lib/org/settings";
import { recordOutboundText } from "@/lib/agent/tools/builtin/_record-outbound";
import { cop, type Guia, textoDespachado, textoPagoRecibido } from "./mensajes";
import {
  CUERPO_PEDIDO_DESPACHADO,
  CUERPO_PEDIDO_PAGADO,
  PLANTILLA_PEDIDO_DESPACHADO,
  PLANTILLA_PEDIDO_PAGADO,
} from "./plantillas";

// Aviso de Medusa a Lula cuando un pedido de la tienda se paga, se cancela o sale.
// Medusa manda: la org, el pedido y la conversación salen de la fila de Lula,
// nunca del cuerpo del aviso.

export type AvisoPedido = {
  tipo: "pagado" | "cancelado" | "despachado";
  /** Solo en "despachado", y solo si Medusa trae número de guía. */
  guia?: Guia;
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

  if (aviso.tipo === "cancelado") return cancelado(db, p, aviso);
  if (aviso.tipo === "despachado") return despachado(db, p, aviso);
  return pagado(db, p, aviso);
}

const enlaceMedusa = (aviso: AvisoPedido) => ({
  medusaOrderId: aviso.orderId,
  medusaDisplayId: aviso.displayId,
  medusaOrderUrl: `${ADMIN_PEDIDOS}/${aviso.orderId}`,
});

async function pagado(db: DB, p: Pedido, aviso: AvisoPedido): Promise<{ status: 200 }> {
  if (p.status === "pagado" && p.medusaOrderId === aviso.orderId) return { status: 200 };
  // Medusa ya canceló este mismo pedido: un pagado atrasado no lo revive.
  if (p.status === "cancelado" && p.medusaOrderId === aviso.orderId) return { status: 200 };

  // Update condicionado: si llegan dos avisos a la vez, solo uno gana y confirma.
  const ganados = await db
    .update(orders)
    .set({ status: "pagado", ...enlaceMedusa(aviso) })
    .where(
      and(
        eq(orders.id, p.id),
        or(ne(orders.status, "pagado"), isNull(orders.medusaOrderId), ne(orders.medusaOrderId, aviso.orderId)),
        or(ne(orders.status, "cancelado"), isNull(orders.medusaOrderId), ne(orders.medusaOrderId, aviso.orderId)),
      ),
    )
    .returning({ id: orders.id });
  if (ganados.length === 0) return { status: 200 };

  // Lo que pase de aquí en adelante nunca cambia el 200: el pago ya quedó registrado.
  try {
    // Alguien lo canceló a mano (o venció el cobro) y el cliente pagó igual: queda constancia.
    if (p.status === "cancelado") await nota(db, p, "Pedido reactivado porque el cliente pagó después de la cancelación");
    if (p.conversationId && aviso.total !== p.totalCop)
      await nota(db, p, `Medusa cobró ${cop(aviso.total)} y Lula tenía ${cop(p.totalCop)}`);
    await avisarAlCliente(db, p, {
      texto: (nombre) => textoPagoRecibido(nombre, aviso.total, aviso.displayId),
      plantilla: PLANTILLA_PEDIDO_PAGADO,
      cuerpoPlantilla: CUERPO_PEDIDO_PAGADO,
      params: (nombre) => [nombre, cop(aviso.total), String(aviso.displayId)],
      notaSiFalla: NOTA_SIN_CONFIRMAR,
    });
  } catch (e) {
    console.error("[tienda-pedido] no se pudo confirmar el pago", p.id, e);
  }
  return { status: 200 };
}

/**
 * Medusa canceló el pedido: Lula lo pasa a cancelado y deja nota. Al cliente no se le
 * escribe, eso lo hace una persona. Se cancela en cualquier estado del tablero que no sea cancelado.
 */
async function cancelado(db: DB, p: Pedido, aviso: AvisoPedido): Promise<{ status: 200 }> {
  // Ya salió: no se cambia el estado, solo queda la nota (una vez) para que una persona lo revise.
  if (p.dispatchedAt) {
    try {
      const texto = "La tienda canceló un pedido que ya está despachado; revísalo";
      const repetida = p.conversationId
        ? (
            await db
              .select({ id: conversationNotes.id })
              .from(conversationNotes)
              .where(and(eq(conversationNotes.conversationId, p.conversationId), eq(conversationNotes.body, texto)))
              .limit(1)
          ).length > 0
        : true;
      if (!repetida) await nota(db, p, texto);
    } catch (e) {
      console.error("[tienda-pedido] no se pudo dejar la nota de cancelación", p.id, e);
    }
    return { status: 200 };
  }
  const ganados = await db
    .update(orders)
    .set({ status: "cancelado", ...enlaceMedusa(aviso) })
    .where(and(eq(orders.id, p.id), ne(orders.status, "cancelado")))
    .returning({ id: orders.id });
  if (ganados.length === 0) return { status: 200 };
  try {
    await nota(
      db,
      p,
      `Medusa canceló el pedido #${aviso.displayId}. Al cliente no se le escribió: eso lo hace una persona.`,
    );
  } catch (e) {
    console.error("[tienda-pedido] no se pudo dejar la nota de cancelación", p.id, e);
  }
  return { status: 200 };
}

/**
 * Medusa despachó el pedido: Lula guarda la guía en `shippingQuoteJson.guia` y
 * `dispatchedAt` (si una persona ya lo había marcado a mano, se respeta esa hora), y le
 * avisa al cliente una sola vez. Con guía, lo que no se repite es la guía: el pedido pudo
 * estar despachado a mano antes. Sin guía solo se marca el despacho y queda la nota.
 */
async function despachado(db: DB, p: Pedido, aviso: AvisoPedido): Promise<{ status: 200 }> {
  const { guia } = aviso;
  return guia ? despachadoConGuia(db, p, aviso, guia) : despachadoSinGuia(db, p, aviso);
}

async function despachadoConGuia(db: DB, p: Pedido, aviso: AvisoPedido, guia: Guia): Promise<{ status: 200 }> {
  const envio = leerObjeto(p.shippingQuoteJson);
  if (envio.guia) return { status: 200 };
  const ahora = Math.floor(Date.now() / 1000);
  // Update condicionado sobre la guía: de dos avisos a la vez, o uno repetido, solo uno gana.
  // Un JSON dañado cuenta como sin guía (json_extract fallaría sobre él).
  const ganados = await db
    .update(orders)
    .set({
      dispatchedAt: sql`coalesce(${orders.dispatchedAt}, ${ahora})`,
      shippingQuoteJson: JSON.stringify({ ...envio, guia }),
    })
    .where(
      and(
        eq(orders.id, p.id),
        sql`(case when json_valid(${orders.shippingQuoteJson}) then json_extract(${orders.shippingQuoteJson}, '$.guia') end) is null`,
      ),
    )
    .returning({ id: orders.id });
  if (ganados.length === 0) return { status: 200 };

  try {
    const con = guia.transportadora?.trim() ? ` (${guia.transportadora.trim()})` : "";
    await avisarAlCliente(db, p, {
      texto: () => textoDespachado(aviso.displayId, guia),
      plantilla: PLANTILLA_PEDIDO_DESPACHADO,
      cuerpoPlantilla: CUERPO_PEDIDO_DESPACHADO,
      params: (nombre) => [nombre, String(aviso.displayId), guia.numero],
      notaSiFalla: `No se pudo avisar del despacho por WhatsApp. Guía: ${guia.numero}${con}`,
    });
  } catch (e) {
    console.error("[tienda-pedido] no se pudo avisar del despacho", p.id, e);
  }
  return { status: 200 };
}

/** Sin guía no hay qué decirle al cliente: si el pedido ya estaba despachado, no se toca. */
async function despachadoSinGuia(db: DB, p: Pedido, aviso: AvisoPedido): Promise<{ status: 200 }> {
  if (p.dispatchedAt) return { status: 200 };
  const ganados = await db
    .update(orders)
    .set({ dispatchedAt: new Date() })
    .where(and(eq(orders.id, p.id), isNull(orders.dispatchedAt)))
    .returning({ id: orders.id });
  if (ganados.length === 0) return { status: 200 };
  try {
    await nota(
      db,
      p,
      `Medusa marcó el pedido #${aviso.displayId} como despachado sin número de guía: al cliente no se le avisó.`,
    );
  } catch (e) {
    console.error("[tienda-pedido] no se pudo dejar la nota del despacho", p.id, e);
  }
  return { status: 200 };
}

function leerObjeto(json: string | null): Record<string, unknown> {
  if (!json) return {};
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

type AvisoCliente = {
  /** Texto libre, dentro de la ventana de 24 h. */
  texto: (nombre: string) => string;
  /** Plantilla de Meta, fuera de la ventana. */
  plantilla: string;
  cuerpoPlantilla: string;
  params: (nombre: string) => string[];
  /** Nota interna si WhatsApp no deja enviar. */
  notaSiFalla: string;
};

/** Dentro de 24 h escribe texto libre; fuera, la plantilla. Si nada sale, deja nota interna. */
async function avisarAlCliente(db: DB, p: Pedido, a: AvisoCliente): Promise<void> {
  if (!p.conversationId) return;
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, p.conversationId), eq(conversations.orgId, p.orgId)));
  if (!conv) return;

  try {
    if (!conv.phone && !conv.bsuid) {
      await nota(db, p, a.notaSiFalla);
      return;
    }
    const nombre = await primerNombre(db, p, conv.contactId);
    const settings = await getOrgSettings(db, p.orgId);
    const to = recipientFrom(conv);

    if (await ventanaAbierta(db, p.orgId, conv.id)) {
      const body = a.texto(nombre);
      const r = await sendText(settings, { to, body });
      const wamid = "error" in r ? null : r.wamid;
      await recordOutboundText(db, { orgId: p.orgId, conversationId: conv.id, wamid, body });
      if (!wamid) await nota(db, p, a.notaSiFalla);
      return;
    }

    const params = a.params(nombre);
    const r = await sendTemplate(settings, {
      to,
      templateName: a.plantilla,
      language: "es",
      components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }],
    });
    const wamid = "error" in r ? null : r.wamid;
    await recordOutboundText(db, {
      orgId: p.orgId,
      conversationId: conv.id,
      wamid,
      type: "template",
      body: a.cuerpoPlantilla.replace(/\{\{(\d)\}\}/g, (_, i: string) => params[Number(i) - 1] ?? ""),
    });
    if (!wamid) await nota(db, p, a.notaSiFalla);
  } catch (e) {
    await nota(db, p, a.notaSiFalla).catch(() => {});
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
