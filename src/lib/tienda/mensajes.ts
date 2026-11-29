import type { BolsaMedusa, LinkVivo, OpcionCompra } from "./medusa-store";

// Textos deterministas: el modelo nunca escribe cifras de dinero.

const fmtCop = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });

/** 39900 -> "$39.900". */
export function cop(n: number): string {
  return `$${fmtCop.format(Math.round(n)).replace(/[  ]/g, " ")}`;
}

/** Hora de Bogotá como "3:45 p. m.", con espacios normales. */
export function horaColombia(d: Date): string {
  return new Intl.DateTimeFormat("es-CO", {
    timeZone: "America/Bogota",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(d)
    .replace(/[  ]/g, " ")
    .replace(/\s?([ap])\.?\s?m\.?$/i, (_, x: string) => ` ${x.toLowerCase()}. m.`);
}

export function textoOpcionesEnvio(o: OpcionCompra[]): string {
  const lineas = o.map((x, i) => {
    const dias = x.dias == null ? "" : ` (${x.dias} ${x.dias === 1 ? "día" : "días"})`;
    return `${i + 1}. ${x.nombre}: ${cop(x.precio)}${dias}`;
  });
  return `¿Cómo te lo enviamos?\n${lineas.join("\n")}\n\nRespóndeme con el número.`;
}

export function textoResumen(b: BolsaMedusa, envioNombre: string, link: LinkVivo): string {
  const items = b.items.map((it) => {
    const nombre = it.variant_title ? `${it.title} · ${it.variant_title}` : it.title;
    return `• ${it.quantity} × ${nombre} · ${cop(it.quantity * it.unit_price)}`;
  });
  return [
    "Tu pedido en luladev:",
    ...items,
    `Envío (${envioNombre}): ${cop(b.shipping_total)}`,
    `*Total: ${cop(b.total)}*`,
    "",
    `Paga aquí: ${link.url}`,
    `El link sirve hasta las ${horaColombia(link.vence)}`,
  ].join("\n");
}

export function textoPagoRecibido(nombre: string, total: number, displayId: number): string {
  return `Recibimos tu pago de ${cop(total)}, ${nombre}. Tu pedido en luladev es el #${displayId} y ya lo estamos alistando.`;
}

/** Guía del envío tal como la manda Medusa (`labels[0]` del fulfillment). */
export type Guia = { numero: string; url?: string | null; transportadora?: string | null };

export function textoDespachado(displayId: number, guia: Guia): string {
  const con = guia.transportadora?.trim() ? ` con ${guia.transportadora.trim()}` : "";
  const texto = `Tu pedido #${displayId} ya salió${con}. Guía: ${guia.numero}.`;
  return guia.url?.trim() ? `${texto}\nSíguelo aquí: ${guia.url.trim()}` : texto;
}
