import { totalACobrar } from "./total";

type OrderLike = { id: string; totalCop: number; itemsJson: string; shippingQuoteJson?: string | null };

export function buildOrderSummaryText(order: OrderLike): string {
  let items: Array<{ nombre?: string; cantidad?: number; subtotal?: number }> = [];
  try {
    items = JSON.parse(order.itemsJson);
  } catch {
    items = [];
  }
  const fmt = (n: number) => `$${new Intl.NumberFormat("es-CO").format(n)}`;
  const lines = items.map(
    (i) => `• ${i.cantidad ?? 1}x ${i.nombre ?? "Producto"}: ${fmt(i.subtotal ?? 0)}`,
  );
  // Con envío cotizado el resumen lo desglosa: es el mismo monto que cobra el link de pago.
  const { productosCop, envioCop, totalCop } = totalACobrar({
    totalCop: order.totalCop,
    shippingQuoteJson: order.shippingQuoteJson ?? null,
  });
  const cierre =
    envioCop > 0
      ? [`Productos: ${fmt(productosCop)}`, `Envío: ${fmt(envioCop)}`, `Total: ${fmt(totalCop)}`]
      : [`Total: ${fmt(totalCop)}`];
  return [`Resumen de tu pedido (${order.id.slice(0, 8)}):`, ...lines, ...cierre].join("\n");
}
