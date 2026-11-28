/**
 * Carritos del catálogo de WhatsApp. Meta los manda como mensaje `type: "order"`
 * con el código de cada producto (product_retailer_id), cantidad y precio
 * unitario, pero sin el nombre. El resumen es texto plano: lo lee la bandeja y
 * también el agente de IA en su historial.
 */

export type ItemPedido = { retailerId: string; cantidad: number; precio: number; moneda: string };
export type PedidoCatalogo = { catalogId: string | null; nota: string | null; items: ItemPedido[] };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMsg = Record<string, any>;

const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export function leerPedido(msg: AnyMsg): PedidoCatalogo | null {
  if (msg?.type !== "order" || !msg.order) return null;
  const crudos: unknown[] = Array.isArray(msg.order.product_items) ? msg.order.product_items : [];
  const items = crudos.flatMap((raw): ItemPedido[] => {
    const i = (raw ?? {}) as Record<string, unknown>;
    const retailerId = texto(i.product_retailer_id);
    const cantidad = Number(i.quantity);
    const precio = Number(i.item_price);
    if (!retailerId || !Number.isInteger(cantidad) || cantidad <= 0 || !Number.isFinite(precio) || precio < 0)
      return [];
    return [{ retailerId, cantidad, precio, moneda: texto(i.currency)?.toUpperCase() ?? "COP" }];
  });
  if (!items.length) return null;
  return { catalogId: texto(msg.order.catalog_id), nota: texto(msg.order.text), items };
}

function dinero(valor: number, moneda: string): string {
  if (moneda === "COP") return `$${Math.round(valor).toLocaleString("es-CO")}`;
  return `${moneda} ${valor.toLocaleString("es-CO", { maximumFractionDigits: 2 })}`;
}

/** `nombres`: código del producto → nombre en el catálogo. Sin nombre va el código. */
export function resumenPedido(p: PedidoCatalogo, nombres: ReadonlyMap<string, string> = new Map()): string {
  const unidades = p.items.reduce((n, i) => n + i.cantidad, 0);
  const monedas = new Set(p.items.map((i) => i.moneda));
  const conteo = `${unidades} ${unidades === 1 ? "producto" : "productos"}`;
  const [moneda] = monedas;
  const total =
    monedas.size === 1 && moneda
      ? `, total ${dinero(p.items.reduce((s, i) => s + i.precio * i.cantidad, 0), moneda)}`
      : "";
  return [
    `Pedido del catálogo: ${conteo}${total}`,
    ...p.items.map(
      (i) => `${i.cantidad} × ${nombres.get(i.retailerId) ?? i.retailerId} = ${dinero(i.precio * i.cantidad, i.moneda)}`,
    ),
    ...(p.nota ? [`Nota del cliente: ${p.nota}`] : []),
  ].join("\n");
}
