import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, isNotNull, lt, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { conversations, orders } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { sendText } from "@/lib/meta/client";
import { recipientFrom } from "@/lib/meta/recipient";
import { getOrgSettings } from "@/lib/org/settings";
import type { ToolContext } from "@/lib/agent/tools/types";
import { recordOutboundText } from "@/lib/agent/tools/builtin/_record-outbound";
import { type BolsaMedusa, ErrorTienda, type LinkVivo, type MedusaStore, type OpcionCompra, tiendaDeOrg } from "./medusa-store";
import { horaColombia, textoResumen } from "./mensajes";

// Orquesta el cobro en la tienda Medusa. Ninguna cifra viene del modelo:
// precios, envío y total salen de la bolsa de Medusa.

export type DatosCobro = {
  items: { variantId: string; cantidad: number }[];
  cliente: { nombre: string; correo: string };
  direccion: { linea1: string; linea2?: string; ciudad: string; departamento: string };
};

const METODO = "efipay_tienda";

/** Lo que se guarda en `shippingAddressJson`: la dirección, el cliente y la huella de la bolsa. */
type DireccionGuardada = DatosCobro["direccion"] & { nombre?: string; correo?: string; huella?: string };
/** Lo que se guarda en `shippingQuoteJson`: las opciones mostradas, o la elegida al cobrar. */
type EnvioGuardado = { opciones?: { clave: string; nombre: string }[]; clave?: string; nombre?: string };

type Pedido = typeof orders.$inferSelect;

/** Junta variantes repetidas sumando cantidades, en el orden en que llegaron. */
export function juntarItems(items: DatosCobro["items"]): DatosCobro["items"] {
  const suma = new Map<string, number>();
  for (const i of items) suma.set(i.variantId, (suma.get(i.variantId) ?? 0) + i.cantidad);
  return [...suma].map(([variantId, cantidad]) => ({ variantId, cantidad }));
}

const normal = (s: string | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Items ordenados por variantId más la dirección normalizada; el envío no entra. */
export function huella(d: DatosCobro): string {
  const items = juntarItems(d.items)
    .sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0))
    .map((i) => `${i.variantId}x${i.cantidad}`);
  const { linea1, linea2, ciudad, departamento } = d.direccion;
  const dir = [linea1, linea2, ciudad, departamento].map(normal);
  return createHash("sha256").update(JSON.stringify([items, dir])).digest("hex").slice(0, 32);
}

const leer = <T>(json: string | null): T | null => {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
};

async function conversacion(ctx: ToolContext) {
  const [conv] = await ctx.db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, ctx.conversationId), eq(conversations.orgId, ctx.orgId)));
  if (!conv) throw new ErrorTienda("No encontré la conversación.", false);
  return conv;
}

/** Los 10 dígitos del celular colombiano de la conversación; cualquier otro número no se cobra. */
function celularColombiano(phone: string | null): string {
  const digitos = (phone ?? "").replace(/\D/g, "");
  const m = /^57(\d{10})$/.exec(digitos);
  if (!m?.[1]) throw new ErrorTienda("El número no es colombiano: el envío es solo nacional.", false);
  return m[1];
}

async function tienda(ctx: ToolContext): Promise<MedusaStore> {
  const store = await tiendaDeOrg(ctx.db, ctx.orgId);
  if (!store) throw new ErrorTienda("Esta cuenta no tiene la tienda Medusa conectada.", false);
  return store;
}

async function pedidoPendiente(ctx: ToolContext): Promise<Pedido | null> {
  const [p] = await ctx.db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.orgId, ctx.orgId),
        eq(orders.conversationId, ctx.conversationId),
        eq(orders.status, "pendiente"),
        isNotNull(orders.medusaCartId),
      ),
    )
    .orderBy(desc(orders.createdAt))
    .limit(1);
  return p ?? null;
}

async function siguienteNumero(ctx: ToolContext): Promise<number> {
  const [r] = await ctx.db
    .select({ max: sql<number>`coalesce(max(${orders.numero}), 0)` })
    .from(orders)
    .where(eq(orders.orgId, ctx.orgId));
  return (r?.max ?? 0) + 1;
}

/** Manda un texto al cliente y lo deja en la bandeja. Si Meta falla, lanza. */
export async function enviarAlCliente(ctx: ToolContext, texto: string): Promise<void> {
  const conv = await conversacion(ctx);
  if (!conv.phone && !conv.bsuid) throw new ErrorTienda("La conversación no tiene a quién escribirle.", false);
  const settings = await getOrgSettings(ctx.db, ctx.orgId);
  const r = await sendText(settings, { to: recipientFrom(conv), body: texto });
  if ("error" in r) throw new ErrorTienda(`WhatsApp no dejó enviar el mensaje: ${r.error.message}`, false);
  await recordOutboundText(ctx.db, {
    orgId: ctx.orgId,
    conversationId: ctx.conversationId,
    wamid: r.wamid,
    body: texto,
  });
}

/**
 * Deja lista la bolsa de Medusa con los items y la dirección, y trae las opciones de envío.
 * Si ya hay un link vivo, no toca Medusa: dice si la bolsa pedida es la misma de ese link.
 */
export async function prepararBolsa(
  ctx: ToolContext,
  d: DatosCobro,
): Promise<
  | { tipo: "opciones"; pedidoId: string; opciones: OpcionCompra[] }
  | { tipo: "link-vivo"; pedidoId: string; venceA: string; mismaBolsa: boolean }
> {
  const conv = await conversacion(ctx);
  const celular10 = celularColombiano(conv.phone);
  const store = await tienda(ctx);
  const items = juntarItems(d.items);
  const firma = huella(d);

  const previo = await pedidoPendiente(ctx);
  // Antes de tocar la bolsa: cambiarla borra las sesiones de pago y dejaría un link vivo huérfano.
  if (previo?.medusaCartId) {
    const vivo = await store.linkVivo(previo.medusaCartId);
    if (vivo) {
      const guardada = leer<DireccionGuardada>(previo.shippingAddressJson);
      return {
        tipo: "link-vivo",
        pedidoId: previo.id,
        venceA: horaColombia(vivo.vence),
        mismaBolsa: guardada?.huella === firma,
      };
    }
  }

  // Mientras se prepara, la fila no tiene huella ni opciones: si algo falla a mitad,
  // `cobrar` no puede correr sobre una bolsa a medias.
  const direccion: DireccionGuardada = { ...d.direccion, nombre: d.cliente.nombre, correo: d.cliente.correo };
  const enPreparacion = {
    shippingAddressJson: JSON.stringify(direccion),
    shippingQuoteJson: null,
    itemsJson: JSON.stringify(items),
    linkPagoUrl: null,
    linkPagoVenceAt: null,
  };

  let pedidoId: string;
  let cartId: string;
  if (previo?.medusaCartId) {
    pedidoId = previo.id;
    cartId = previo.medusaCartId;
    await ctx.db.update(orders).set(enPreparacion).where(eq(orders.id, pedidoId));
    await store.cambiarItems(cartId, items);
  } else {
    // La fila va primero para que lula_pedido_id ya exista en la metadata de la bolsa.
    pedidoId = randomUUID();
    await ctx.db.insert(orders).values({
      id: pedidoId,
      orgId: ctx.orgId,
      conversationId: ctx.conversationId,
      contactId: conv.contactId ?? null,
      ...enPreparacion,
      totalCop: 0,
      numero: await siguienteNumero(ctx),
      status: "pendiente",
      paymentMethod: METODO,
      createdAt: new Date(),
    });
    let bolsa: BolsaMedusa;
    try {
      bolsa = await store.crearBolsa({
        email: d.cliente.correo,
        items,
        metadata: {
          origen: "lula",
          lula_org_id: ctx.orgId,
          lula_conversacion_id: ctx.conversationId,
          lula_pedido_id: pedidoId,
          // Desde el admin de Medusa se abre el chat de donde salió el pedido.
          lula_conversacion_url: `${env.PUBLIC_BASE_URL ?? env.BETTER_AUTH_URL}/inbox/${ctx.conversationId}`,
        },
      });
    } catch (e) {
      // Sin bolsa no hay nada que cobrar: no se deja un pedido a medias.
      await ctx.db.delete(orders).where(eq(orders.id, pedidoId));
      throw e;
    }
    cartId = bolsa.id;
    await ctx.db.update(orders).set({ medusaCartId: cartId }).where(eq(orders.id, pedidoId));
  }

  await store.ponerDireccion(cartId, { nombre: d.cliente.nombre, ...d.direccion, celular10 });
  const opciones = await store.opcionesDeEnvio(cartId, d.direccion.ciudad, d.direccion.departamento);
  if (!opciones?.length) throw new ErrorTienda("Todavía no llegamos a esa ciudad.", true);

  // Solo con la bolsa lista quedan la huella y las opciones que `cobrar` acepta.
  const envio: EnvioGuardado = { opciones: opciones.map(({ clave, nombre }) => ({ clave, nombre })) };
  await ctx.db
    .update(orders)
    .set({
      shippingAddressJson: JSON.stringify({ ...direccion, huella: firma }),
      shippingQuoteJson: JSON.stringify(envio),
    })
    .where(eq(orders.id, pedidoId));
  return { tipo: "opciones", pedidoId, opciones };
}

async function pedidoDeTienda(ctx: ToolContext, pedidoId: string): Promise<Pedido & { medusaCartId: string }> {
  const [p] = await ctx.db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.id, pedidoId),
        eq(orders.orgId, ctx.orgId),
        eq(orders.conversationId, ctx.conversationId),
      ),
    );
  if (!p?.medusaCartId || p.status !== "pendiente")
    throw new ErrorTienda("No hay un pedido de la tienda pendiente en esta conversación.", false);
  return { ...p, medusaCartId: p.medusaCartId };
}

/** Reenvía el resumen del link vivo tal cual: no crea otra sesión de pago. */
async function reenviar(ctx: ToolContext, store: MedusaStore, p: Pedido & { medusaCartId: string }, vivo: LinkVivo) {
  const bolsa = await store.leerBolsa(p.medusaCartId);
  const nombre = leer<EnvioGuardado>(p.shippingQuoteJson)?.nombre ?? "Envío";
  await ctx.db
    .update(orders)
    .set({ linkPagoUrl: vivo.url, linkPagoVenceAt: vivo.vence })
    .where(eq(orders.id, p.id));
  await enviarAlCliente(ctx, textoResumen(bolsa, nombre, vivo));
  return { venceA: horaColombia(vivo.vence) };
}

/** Si el pedido tiene link vivo, le reenvía al cliente ese resumen. */
export async function reenviarLinkVivo(ctx: ToolContext, pedidoId: string): Promise<{ venceA: string }> {
  const p = await pedidoDeTienda(ctx, pedidoId);
  const store = await tienda(ctx);
  const vivo = await store.linkVivo(p.medusaCartId);
  if (!vivo) throw new ErrorTienda("El link de pago acaba de vencer. Vuelve a llamar opciones_envio_tienda.", false);
  return reenviar(ctx, store, p, vivo);
}

/**
 * Nombre de la opción elegida. Solo vale una clave de las opciones guardadas, o la misma
 * con la que ya se cobró (link vencido). Sin eso, la bolsa no quedó lista para cobrar.
 */
function nombreDeEnvio(guardado: EnvioGuardado | null, clave: string): string {
  if (guardado?.opciones?.length) {
    const o = guardado.opciones.find((x) => x.clave === clave);
    if (!o)
      throw new ErrorTienda(
        "Esa clave no es una de las opciones de envío que se le mostraron al cliente. Usa una de esas claves.",
        false,
      );
    return o.nombre;
  }
  if (guardado?.clave === clave && guardado.nombre) return guardado.nombre;
  throw new ErrorTienda("Hay que volver a mostrar las opciones de envío: llama opciones_envio_tienda.", false);
}

/**
 * Aplica el envío elegido, crea el link de Efipay, guarda las cifras de Medusa en el pedido
 * y le manda al cliente el resumen. Si ya hay link vivo, solo reenvía ese resumen.
 */
export async function cobrar(ctx: ToolContext, pedidoId: string, clave: string): Promise<{ venceA: string }> {
  const p = await pedidoDeTienda(ctx, pedidoId);
  const store = await tienda(ctx);
  const vivo = await store.linkVivo(p.medusaCartId);
  if (vivo) return reenviar(ctx, store, p, vivo);

  const nombreEnvio = nombreDeEnvio(leer<EnvioGuardado>(p.shippingQuoteJson), clave);
  const dir = leer<DireccionGuardada>(p.shippingAddressJson);
  if (!dir?.ciudad || !dir.nombre || !dir.correo)
    throw new ErrorTienda("Al pedido le faltan los datos del cliente. Vuelve a llamar opciones_envio_tienda.", false);
  const celular10 = celularColombiano((await conversacion(ctx)).phone);

  await store.aplicarEnvio(p.medusaCartId, clave, dir.ciudad);
  const link = await store.crearLink(p.medusaCartId, { nombre: dir.nombre, correo: dir.correo, celular: celular10 });
  const bolsa = await store.leerBolsa(p.medusaCartId);

  await ctx.db
    .update(orders)
    .set({
      itemsJson: JSON.stringify(
        bolsa.items.map((i) => ({
          variantId: i.variant_id,
          nombre: i.variant_title ? `${i.title} · ${i.variant_title}` : i.title,
          cantidad: i.quantity,
          precioUnitario: i.unit_price,
          // El panel de pedidos lee `subtotal`; sale de las cifras de Medusa.
          subtotal: i.quantity * i.unit_price,
        })),
      ),
      totalCop: bolsa.total,
      shippingQuoteJson: JSON.stringify({ clave, nombre: nombreEnvio, precio: bolsa.shipping_total }),
      linkPagoUrl: link.url,
      linkPagoVenceAt: link.vence,
    })
    .where(eq(orders.id, p.id));

  // Se guarda antes de enviar: si WhatsApp falla, el reintento reenvía este mismo link.
  await enviarAlCliente(ctx, textoResumen(bolsa, nombreEnvio, link));
  return { venceA: horaColombia(link.vence) };
}

/** Horas que se espera después de vencido el link antes de cancelar el pedido. */
const HORAS_GRACIA_COBRO = 48;

/**
 * Cancela los pedidos de la tienda que siguen pendientes y cuyo link de pago
 * venció hace más de 48 h. Los que no tienen vencimiento no se tocan.
 * Devuelve cuántos canceló.
 */
export async function cancelarCobrosVencidos(db: DB, ahora = new Date()): Promise<number> {
  const limite = new Date(ahora.getTime() - HORAS_GRACIA_COBRO * 3_600_000);
  const filas = await db
    .update(orders)
    .set({ status: "cancelado" })
    .where(
      and(
        eq(orders.status, "pendiente"),
        eq(orders.paymentMethod, METODO),
        isNotNull(orders.linkPagoVenceAt),
        lt(orders.linkPagoVenceAt, limite),
      ),
    )
    .returning({ id: orders.id });
  return filas.length;
}
