type PedidoConEnvio = { totalCop: number; shippingQuoteJson: string | null };

/** Costo de envío cotizado y persistido en el pedido (cotizar_envio), o 0 si no hay. */
export function envioCotizadoCop(order: { shippingQuoteJson: string | null }): number {
  if (!order.shippingQuoteJson) return 0;
  try {
    const q = JSON.parse(order.shippingQuoteJson) as { priceCop?: unknown } | null;
    const n = q?.priceCop;
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  } catch {
    return 0;
  }
}

/** Total a cobrar en el flujo viejo: productos + envío cotizado. */
export function totalACobrar(order: PedidoConEnvio): { productosCop: number; envioCop: number; totalCop: number } {
  const envioCop = envioCotizadoCop(order);
  return { productosCop: order.totalCop, envioCop, totalCop: order.totalCop + envioCop };
}
