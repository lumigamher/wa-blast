import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { conversations, orders } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { sendText } from "@/lib/meta/client";
import { recipientFrom } from "@/lib/meta/recipient";
import { getOrgSettings } from "@/lib/org/settings";
import type { ToolContext } from "@/lib/agent/tools/types";
import { recordOutboundText } from "@/lib/agent/tools/builtin/_record-outbound";
import { type BolsaMedusa, ErrorTienda, FallaTienda, type LinkVivo, type MedusaStore, type OpcionCompra, tiendaDeOrg } from "./medusa-store";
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
type OpcionGuardada = { clave: string; nombre: string };
/**
 * Lo que se guarda en `shippingQuoteJson`: las opciones en el orden en que se le mostraron
 * al cliente (el número que responde es su posición) y, al cobrar, la elegida con su precio.
 */
export type EnvioGuardado = {
  opciones?: OpcionGuardada[];
  clave?: string;
  nombre?: string;
  precio?: number;
  guia?: { numero: string; url?: string | null; transportadora?: string | null };
};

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
  if (!conv) throw new FallaTienda("No encontré la conversación.");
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
  if (!store) throw new FallaTienda("Esta cuenta no tiene la tienda Medusa conectada.");
  return store;
}

/**
 * El pedido de la tienda en curso: tiene bolsa, Medusa aún no lo cerró, está pendiente o
 * confirmado y nadie lo despachó. Uno marcado pagado o despachado a mano no se reutiliza:
 * reescribir su bolsa y abrirle otro link sería cobrarlo otra vez.
 */
export async function pedidoActivo(ctx: ToolContext): Promise<Pedido | null> {
  const [p] = await ctx.db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.orgId, ctx.orgId),
        eq(orders.conversationId, ctx.conversationId),
        isNotNull(orders.medusaCartId),
        isNull(orders.medusaOrderId),
        inArray(orders.status, ["pendiente", "confirmado"]),
        isNull(orders.dispatchedAt),
      ),
    )
    .orderBy(desc(orders.createdAt))
    .limit(1);
  return p ?? null;
}

/**
 * Pedidos de la conversación con un link que todavía podría pagarse, en cualquier estado
 * (el tablero pudo cancelarlo o marcarlo pagado): mientras uno viva no se abre otro cobro.
 */
async function conLinkPorVencer(ctx: ToolContext): Promise<Pedido[]> {
  return ctx.db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.orgId, ctx.orgId),
        eq(orders.conversationId, ctx.conversationId),
        isNotNull(orders.medusaCartId),
        isNull(orders.medusaOrderId),
        gt(orders.linkPagoVenceAt, new Date()),
      ),
    )
    .orderBy(desc(orders.createdAt));
}

/** Manda un texto al cliente y lo deja en la bandeja. Si Meta falla, lanza. */
export async function enviarAlCliente(ctx: ToolContext, texto: string): Promise<void> {
  const conv = await conversacion(ctx);
  if (!conv.phone && !conv.bsuid) throw new FallaTienda("La conversación no tiene a quién escribirle.");
  const settings = await getOrgSettings(ctx.db, ctx.orgId);
  const r = await sendText(settings, { to: recipientFrom(conv), body: texto });
  if ("error" in r) throw new FallaTienda(`WhatsApp no dejó enviar el mensaje: ${r.error.message}`);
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

  const previo = await pedidoActivo(ctx);
  // Antes de tocar o crear una bolsa: cambiarla borra las sesiones de pago y dejaría un link
  // vivo huérfano, y otra bolsa sería otra forma de cobrar lo mismo.
  const revisar = [...(previo ? [previo] : []), ...(await conLinkPorVencer(ctx)).filter((p) => p.id !== previo?.id)];
  for (const p of revisar) {
    if (!p.medusaCartId) continue;
    const vivo = await store.linkVivo(p.medusaCartId);
    if (vivo) {
      const guardada = leer<DireccionGuardada>(p.shippingAddressJson);
      return {
        tipo: "link-vivo",
        pedidoId: p.id,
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
    // El número (max+1) y el insert van en la misma transacción síncrona: dos cobros a la vez
    // no sacan el mismo número. Pendiente (sin migración): índice único (org_id, numero).
    ctx.db.transaction((tx) => {
      const r = tx
        .select({ max: sql<number>`coalesce(max(${orders.numero}), 0)` })
        .from(orders)
        .where(eq(orders.orgId, ctx.orgId))
        .get();
      tx.insert(orders)
        .values({
          id: pedidoId,
          orgId: ctx.orgId,
          conversationId: ctx.conversationId,
          contactId: conv.contactId ?? null,
          ...enPreparacion,
          totalCop: 0,
          numero: (r?.max ?? 0) + 1,
          status: "pendiente",
          paymentMethod: METODO,
          createdAt: new Date(),
        })
        .run();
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

  await store.ponerDireccion(cartId, { nombre: d.cliente.nombre, correo: d.cliente.correo, ...d.direccion, celular10 });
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

/**
 * El pedido de la tienda de esta conversación que Medusa aún no cerró. `activo`: además está
 * en curso como en `pedidoActivo` (para cobrar); sin eso solo se reenvía un link que todavía vive.
 */
async function pedidoDeTienda(
  ctx: ToolContext,
  pedidoId: string,
  activo = true,
): Promise<Pedido & { medusaCartId: string }> {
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
  const enCurso = (p?.status === "pendiente" || p?.status === "confirmado") && !p.dispatchedAt;
  if (!p?.medusaCartId || p.medusaOrderId || (activo && !enCurso))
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
  const p = await pedidoDeTienda(ctx, pedidoId, false);
  const store = await tienda(ctx);
  const vivo = await store.linkVivo(p.medusaCartId);
  if (!vivo) throw new ErrorTienda("El link de pago acaba de vencer. Vuelve a llamar opciones_envio_tienda.", false);
  return reenviar(ctx, store, p, vivo);
}

/** "1", "1 y 2", "1, 2 y 3". */
function numerosValidos(n: number): string {
  const nums = Array.from({ length: n }, (_, i) => String(i + 1));
  return nums.length <= 1 ? (nums[0] ?? "") : `${nums.slice(0, -1).join(", ")} y ${nums.at(-1)}`;
}

/**
 * La opción que eligió el cliente por su número (1 = la primera que se le mostró).
 * Sin número solo vale si hubo una sola opción. Sin opciones guardadas, la bolsa no quedó lista.
 */
function opcionElegida(guardado: EnvioGuardado | null, opcion: number | undefined): OpcionGuardada {
  const ops = guardado?.opciones ?? [];
  if (!ops.length)
    throw new ErrorTienda("Hay que volver a mostrar las opciones de envío: llama opciones_envio_tienda.", false);
  if (opcion === undefined) {
    if (ops.length === 1 && ops[0]) return ops[0];
    throw new ErrorTienda(
      `Falta el número de la opción de envío que eligió el cliente: ${numerosValidos(ops.length)}. Pregúntale cuál quiere.`,
      false,
    );
  }
  const o = Number.isInteger(opcion) && opcion >= 1 ? ops[opcion - 1] : undefined;
  if (!o)
    throw new ErrorTienda(
      `La opción ${opcion} no existe. Las opciones válidas son ${numerosValidos(ops.length)}.`,
      false,
    );
  return o;
}

export type ResultadoCobro = {
  venceA: string;
  /** El cliente pidió otra opción pero ya había un link vivo: se reenvió ese, con este envío. */
  linkPrevioCon?: string;
};

/**
 * Aplica el envío elegido, crea el link de Efipay, guarda las cifras de Medusa en el pedido
 * y le manda al cliente el resumen. Si ya hay link vivo, solo reenvía ese resumen.
 */
export async function cobrar(ctx: ToolContext, pedidoId: string, opcion?: number): Promise<ResultadoCobro> {
  const p = await pedidoDeTienda(ctx, pedidoId);
  const store = await tienda(ctx);
  const guardado = leer<EnvioGuardado>(p.shippingQuoteJson);
  const vivo = await store.linkVivo(p.medusaCartId);
  if (vivo) {
    // Mientras haya link vivo no se cobra otra cosa: se reenvía ese y se avisa si pidió otra opción.
    const r = await reenviar(ctx, store, p, vivo);
    const pedida = opcion === undefined ? undefined : guardado?.opciones?.[opcion - 1]?.clave;
    if (opcion !== undefined && pedida !== guardado?.clave) return { ...r, linkPrevioCon: guardado?.nombre ?? "Envío" };
    return r;
  }
  // Otro pedido de la conversación (cancelado o marcado en el tablero) con link vivo: ese manda.
  for (const otro of await conLinkPorVencer(ctx)) {
    if (otro.id === p.id || !otro.medusaCartId) continue;
    const suyo = await store.linkVivo(otro.medusaCartId);
    if (suyo) {
      const r = await reenviar(ctx, store, { ...otro, medusaCartId: otro.medusaCartId }, suyo);
      return { ...r, linkPrevioCon: leer<EnvioGuardado>(otro.shippingQuoteJson)?.nombre ?? "Envío" };
    }
  }

  const elegida = opcionElegida(guardado, opcion);
  const dir = leer<DireccionGuardada>(p.shippingAddressJson);
  if (!dir?.ciudad || !dir.nombre || !dir.correo)
    throw new ErrorTienda("Al pedido le faltan los datos del cliente. Vuelve a llamar opciones_envio_tienda.", false);
  const celular10 = celularColombiano((await conversacion(ctx)).phone);

  await store.aplicarEnvio(p.medusaCartId, elegida.clave, dir.ciudad);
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
      // Las opciones se quedan: si el link vence, el cliente vuelve a elegir por el mismo número.
      shippingQuoteJson: JSON.stringify({
        opciones: guardado?.opciones,
        clave: elegida.clave,
        nombre: elegida.nombre,
        precio: bolsa.shipping_total,
      } satisfies EnvioGuardado),
      linkPagoUrl: link.url,
      linkPagoVenceAt: link.vence,
    })
    .where(eq(orders.id, p.id));

  // Se guarda antes de enviar: si WhatsApp falla, el reintento reenvía este mismo link.
  await enviarAlCliente(ctx, textoResumen(bolsa, elegida.nombre, link));
  return { venceA: horaColombia(link.vence) };
}

/** Horas que se espera después de vencido el link antes de cancelar el pedido. */
const HORAS_GRACIA_COBRO = 48;

/**
 * Cancela los pedidos de la tienda sin pedido de Medusa, pendientes o confirmados en el
 * tablero, cuyo link de pago venció hace más de 48 h. Los que no tienen vencimiento, los
 * que Medusa ya cerró y los marcados pagados no se tocan.
 * Devuelve cuántos canceló.
 */
export async function cancelarCobrosVencidos(db: DB, ahora = new Date()): Promise<number> {
  const limite = new Date(ahora.getTime() - HORAS_GRACIA_COBRO * 3_600_000);
  const filas = await db
    .update(orders)
    .set({ status: "cancelado" })
    .where(
      and(
        inArray(orders.status, ["pendiente", "confirmado"]),
        isNull(orders.medusaOrderId),
        isNull(orders.dispatchedAt),
        eq(orders.paymentMethod, METODO),
        isNotNull(orders.linkPagoVenceAt),
        lt(orders.linkPagoVenceAt, limite),
      ),
    )
    .returning({ id: orders.id });
  return filas.length;
}
