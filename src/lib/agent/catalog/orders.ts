import { randomUUID } from "node:crypto";
import { and, count, desc, eq, gte, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { orders, conversations, contacts } from "@/lib/db/schema";
import type { CatalogProvider } from "@/lib/agent/integrations/catalog/types";

export type OrderStatus = "pendiente" | "confirmado" | "pagado" | "cancelado";

export type OrderListItem = {
  id: string;
  numero: number | null;
  totalCop: number;
  status: string;
  dispatchedAt: Date | null;
  createdAt: Date;
  phone: string | null;
  contactName: string | null;
  shippingCity: string | null;
  shippingBarrio: string | null;
  shippingQuoteCop: number | null;
  paymentMethod: string | null;
  /** Pedido de Medusa: en los cobros de la tienda, solo existe cuando el pago llegó. */
  medusaOrderId: string | null;
  /** El cliente reportó el pago y nadie lo ha verificado todavía. */
  pagoPorVerificar: boolean;
  items: { nombre: string; cantidad: number }[];
};

export type CreateOrderInput = {
  orgId: string;
  conversationId?: string;
  contactId?: string;
  items: Array<{
    productId: string;
    cantidad: number;
    variantId?: string;
  }>;
};

export type ResolvedOrderItem = {
  productId: string;
  nombre: string;
  precioUnitario: number;
  cantidad: number;
  subtotal: number;
  variantId?: string;
  variantLabel?: string;
  imageUrl?: string;
};

export type CreateOrderResult = {
  orderId: string;
  numero: number;
  totalCop: number;
  items: ResolvedOrderItem[];
};

export async function createOrder(
  db: DB,
  input: CreateOrderInput,
  provider: CatalogProvider
): Promise<CreateOrderResult> {
  const resolvedItems: ResolvedOrderItem[] = [];
  let totalCop = 0;

  // Resolver cada producto y validar disponibilidad
  for (const item of input.items) {
    if (!Number.isInteger(item.cantidad) || item.cantidad <= 0) {
      throw new Error(`Cantidad inválida: ${item.cantidad}`);
    }
    const product = await provider.get(item.productId);
    if (!product) {
      throw new Error(`Producto no encontrado: ${item.productId}`);
    }

    let precioUnitario = product.priceCop;
    let variantId: string | undefined;
    let variantLabel: string | undefined;

    // Si se eligió una variante, validar y usar su precio
    if (item.variantId) {
      const variant = product.variants?.find((v) => v.id === item.variantId);
      if (!variant) {
        throw new Error(`Variante no encontrada: ${item.variantId}`);
      }
      precioUnitario = variant.priceCop ?? product.priceCop;
      variantId = variant.id;
      variantLabel = variant.label;
    }

    const subtotal = precioUnitario * item.cantidad;
    const imageUrl = product.images?.[0]?.url;
    resolvedItems.push({
      productId: product.id,
      nombre: product.name,
      precioUnitario,
      cantidad: item.cantidad,
      subtotal,
      ...(variantId ? { variantId, variantLabel } : {}),
      ...(imageUrl ? { imageUrl } : {}),
    });
    totalCop += subtotal;
  }

  // Anti-duplicados: reusar el pedido pendiente de la conversación
  if (input.conversationId) {
    const latest = await getLatestOrderForConversation(db, input.orgId, input.conversationId);
    if (latest && latest.status === "pendiente") {
      await db.update(orders).set({ itemsJson: JSON.stringify(resolvedItems), totalCop }).where(eq(orders.id, latest.id));
      return { orderId: latest.id, numero: latest.numero ?? 0, totalCop, items: resolvedItems };
    }
  }

  // Crear nuevo pedido
  const orderId = randomUUID();
  const now = new Date();

  // Herencia de dirección: si el contacto ya dio dirección en un pedido anterior,
  // el pedido nuevo nace con ella (el cliente puede corregirla con guardar_direccion_envio).
  let inheritedAddressJson: string | null = null;
  if (input.contactId) {
    const [prev] = await db
      .select({ addr: orders.shippingAddressJson })
      .from(orders)
      .where(
        and(
          eq(orders.orgId, input.orgId),
          eq(orders.contactId, input.contactId),
          isNotNull(orders.shippingAddressJson),
        ),
      )
      .orderBy(desc(orders.createdAt))
      .limit(1);
    inheritedAddressJson = prev?.addr ?? null;
  }

  // El número (max+1) y el insert van en la misma transacción síncrona: dos pedidos a la vez
  // no sacan el mismo número. Pendiente (sin migración): índice único (org_id, numero).
  const numero = db.transaction((tx) => {
    const r = tx
      .select({ max: sql<number>`coalesce(max(${orders.numero}), 0)` })
      .from(orders)
      .where(eq(orders.orgId, input.orgId))
      .get();
    const n = (r?.max ?? 0) + 1;
    tx.insert(orders)
      .values({
        id: orderId,
        orgId: input.orgId,
        conversationId: input.conversationId ?? null,
        contactId: input.contactId ?? null,
        itemsJson: JSON.stringify(resolvedItems),
        totalCop,
        numero: n,
        createdAt: now,
        ...(inheritedAddressJson ? { shippingAddressJson: inheritedAddressJson } : {}),
      })
      .run();
    return n;
  });

  return {
    orderId,
    numero,
    totalCop,
    items: resolvedItems,
  };
}

export async function getLatestOrderForConversation(
  db: DB,
  orgId: string,
  conversationId: string
) {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.orgId, orgId), eq(orders.conversationId, conversationId)))
    .orderBy(desc(orders.createdAt))
    .limit(1);
  return row ?? null;
}

export async function setOrderShipping(
  db: DB,
  orgId: string,
  orderId: string,
  input: { addressJson?: string; quoteJson?: string }
): Promise<void> {
  await db
    .update(orders)
    .set({
      ...(input.addressJson !== undefined ? { shippingAddressJson: input.addressJson } : {}),
      ...(input.quoteJson !== undefined ? { shippingQuoteJson: input.quoteJson } : {}),
    })
    .where(and(eq(orders.id, orderId), eq(orders.orgId, orgId)));
}

function parseShippingCity(json: string | null): string | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as { ciudad?: string };
    return v.ciudad ?? null;
  } catch {
    return null;
  }
}

export async function listOrders(
  db: DB,
  orgId: string,
  opts: {
    status?: OrderStatus;
    limit?: number;
    offset?: number;
    /** "no": sin despachar; "si": despachados (con `dispatchedSince`, solo desde esa fecha). */
    dispatched?: "si" | "no";
    dispatchedSince?: Date;
  } = {},
): Promise<OrderListItem[]> {
  const conds = [eq(orders.orgId, orgId)];
  if (opts.status) conds.push(eq(orders.status, opts.status));
  if (opts.dispatched === "no") conds.push(isNull(orders.dispatchedAt));
  if (opts.dispatched === "si") conds.push(isNotNull(orders.dispatchedAt));
  if (opts.dispatchedSince) conds.push(gte(orders.dispatchedAt, opts.dispatchedSince));
  const base = db
    .select({
      id: orders.id,
      numero: orders.numero,
      totalCop: orders.totalCop,
      status: orders.status,
      dispatchedAt: orders.dispatchedAt,
      createdAt: orders.createdAt,
      shippingAddressJson: orders.shippingAddressJson,
      shippingQuoteJson: orders.shippingQuoteJson,
      itemsJson: orders.itemsJson,
      paymentMethod: orders.paymentMethod,
      medusaOrderId: orders.medusaOrderId,
      pagoReportadoAt: orders.pagoReportadoAt,
      phone: conversations.phone,
      contactName: contacts.name,
    })
    .from(orders)
    .leftJoin(conversations, eq(orders.conversationId, conversations.id))
    .leftJoin(contacts, eq(orders.contactId, contacts.id))
    .where(and(...conds))
    .orderBy(desc(orders.createdAt));
  const rows = opts.limit != null ? await base.limit(opts.limit).offset(opts.offset ?? 0) : await base;
  return rows.map((r) => ({
    id: r.id,
    numero: r.numero,
    totalCop: r.totalCop,
    status: r.status,
    dispatchedAt: r.dispatchedAt,
    createdAt: r.createdAt,
    phone: r.phone,
    contactName: r.contactName,
    shippingCity: parseShippingCity(r.shippingAddressJson),
    shippingBarrio: parseShippingBarrio(r.shippingAddressJson),
    shippingQuoteCop: parseQuotePrice(r.shippingQuoteJson),
    paymentMethod: r.paymentMethod,
    medusaOrderId: r.medusaOrderId,
    pagoPorVerificar: !!r.pagoReportadoAt && r.status !== "pagado" && r.status !== "cancelado",
    items: parseItemsSummary(r.itemsJson),
  }));
}

function parseQuotePrice(json: string | null): number | null {
  if (!json) return null;
  try {
    const q = JSON.parse(json) as { priceCop?: number | null };
    return typeof q.priceCop === "number" ? q.priceCop : null;
  } catch {
    return null;
  }
}

function parseShippingBarrio(json: string | null): string | null {
  if (!json) return null;
  try {
    const a = JSON.parse(json) as { barrio?: string };
    return a.barrio ?? null;
  } catch {
    return null;
  }
}

function parseItemsSummary(json: string): { nombre: string; cantidad: number }[] {
  try {
    const items = JSON.parse(json) as { nombre?: string; cantidad?: number }[];
    return items
      .filter((i) => i.nombre)
      .map((i) => ({ nombre: i.nombre as string, cantidad: i.cantidad ?? 1 }));
  } catch {
    return [];
  }
}

export async function countOrders(
  db: DB,
  orgId: string,
  opts: { status?: OrderStatus } = {},
): Promise<number> {
  const conds = [eq(orders.orgId, orgId)];
  if (opts.status) conds.push(eq(orders.status, opts.status));
  const [row] = await db.select({ n: count() }).from(orders).where(and(...conds));
  return row?.n ?? 0;
}

const ORDER_STATUSES: OrderStatus[] = ["pendiente", "confirmado", "pagado", "cancelado"];

export async function getOrder(db: DB, orgId: string, id: string) {
  const [row] = await db
    .select({
      order: orders,
      phone: conversations.phone,
      contactName: contacts.name,
      city: contacts.city,
    })
    .from(orders)
    .leftJoin(conversations, eq(orders.conversationId, conversations.id))
    .leftJoin(contacts, eq(orders.contactId, contacts.id))
    .where(and(eq(orders.id, id), eq(orders.orgId, orgId)));
  if (!row) return null;
  return { ...row.order, phone: row.phone, contactName: row.contactName, city: row.city, numero: row.order.numero };
}

/** Un cobro de la tienda solo lo da por pagado el aviso de Medusa: a mano no. */
export const COBRO_LO_CONFIRMA_LA_TIENDA = "Este cobro lo confirma la tienda cuando llega el pago";

// Fila que no es un cobro de la tienda esperando el pago de Medusa. Va en el WHERE para que
// el aviso de Medusa y el clic del tablero no se pisen.
const noEsperaPagoTienda = or(
  isNull(orders.paymentMethod),
  ne(orders.paymentMethod, "efipay_tienda"),
  isNotNull(orders.medusaOrderId),
);

async function existe(db: DB, orgId: string, id: string): Promise<boolean> {
  const [r] = await db.select({ id: orders.id }).from(orders).where(and(eq(orders.id, id), eq(orders.orgId, orgId)));
  return !!r;
}

/** Pedido que el cliente ya pagó en la tienda: solo la tienda lo devuelve o cancela (reembolso). */
export const PAGADO_EN_TIENDA = "Este pedido lo pagó el cliente en la tienda; gestiona el reembolso desde la tienda";

const noPagadoEnTienda = or(ne(orders.status, "pagado"), isNull(orders.medusaOrderId));

export async function updateOrderStatus(db: DB, orgId: string, id: string, status: OrderStatus): Promise<void> {
  if (!ORDER_STATUSES.includes(status)) throw new Error("Estado inválido");
  const base = and(eq(orders.id, id), eq(orders.orgId, orgId));
  if (status !== "pagado") {
    // Volver a pendiente/confirmado o cancelar un pedido ya pagado en la tienda no se permite.
    const hecho = await db.update(orders).set({ status }).where(and(base, noPagadoEnTienda)).returning({ id: orders.id });
    if (!hecho.length && (await existe(db, orgId, id))) throw new Error(PAGADO_EN_TIENDA);
    return;
  }
  const hecho = await db.update(orders).set({ status }).where(and(base, noEsperaPagoTienda)).returning({ id: orders.id });
  if (!hecho.length && (await existe(db, orgId, id))) throw new Error(COBRO_LO_CONFIRMA_LA_TIENDA);
}

export async function setOrderDispatched(db: DB, orgId: string, id: string, dispatched: boolean): Promise<void> {
  const base = and(eq(orders.id, id), eq(orders.orgId, orgId));
  // Deshacer un despacho siempre se deja; despachar un cobro de la tienda sin pago, no.
  if (!dispatched) {
    await db.update(orders).set({ dispatchedAt: null }).where(base);
    return;
  }
  const hecho = await db
    .update(orders)
    .set({ dispatchedAt: new Date() })
    .where(and(base, noEsperaPagoTienda))
    .returning({ id: orders.id });
  if (!hecho.length && (await existe(db, orgId, id))) throw new Error(COBRO_LO_CONFIRMA_LA_TIENDA);
}

// ── Tablero ──────────────────────────────────────────────────────────────────

export type BoardData = {
  columns: Record<"nuevos" | "confirmados" | "pagados" | "despachados", OrderListItem[]>;
  cancelados: OrderListItem[];
  todayCount: number;
  todayTotalCop: number;
};

const DISPATCHED_WINDOW_MS = 48 * 3600 * 1000;
const CANCELADOS_VISIBLES = 100;

/** Inicio del día de hoy en Colombia (UTC-5, sin horario de verano), como instante. */
export function inicioDiaColombia(ahora = new Date()): Date {
  const co = new Date(ahora.getTime() - 5 * 3600 * 1000);
  return new Date(Date.UTC(co.getUTCFullYear(), co.getUTCMonth(), co.getUTCDate(), 5, 0, 0));
}

/** Datos del tablero: columnas abiertas sin límite, despachados de 48 h y "Hoy" calculado en SQL. */
export async function getBoardData(db: DB, orgId: string, ahora = new Date()): Promise<BoardData> {
  const desde = new Date(ahora.getTime() - DISPATCHED_WINDOW_MS);
  const [nuevos, confirmados, pagados, despachados, cancelados] = await Promise.all([
    listOrders(db, orgId, { status: "pendiente" }),
    listOrders(db, orgId, { status: "confirmado" }),
    listOrders(db, orgId, { status: "pagado", dispatched: "no" }),
    listOrders(db, orgId, { status: "pagado", dispatched: "si", dispatchedSince: desde }),
    listOrders(db, orgId, { status: "cancelado", limit: CANCELADOS_VISIBLES }),
  ]);
  const [hoy] = await db
    .select({ n: sql<number>`count(*)`, total: sql<number>`coalesce(sum(${orders.totalCop}), 0)` })
    .from(orders)
    .where(and(eq(orders.orgId, orgId), ne(orders.status, "cancelado"), gte(orders.createdAt, inicioDiaColombia(ahora))));
  return {
    columns: { nuevos, confirmados, pagados, despachados },
    cancelados,
    todayCount: Number(hoy?.n ?? 0),
    todayTotalCop: Number(hoy?.total ?? 0),
  };
}
