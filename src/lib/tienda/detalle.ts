// Cómo el panel de pedidos lee los JSON de un cobro de la tienda, que no tienen la forma
// del flujo de pedidos viejo (carrier/priceCop, direccion/barrio).

export type GuiaPanel = { numero: string; url: string | null; transportadora: string | null };
export type EnvioPanel = { carrier: string; priceCop: number | null; deliveryDays: null; guia: GuiaPanel | null };
export type DireccionPanel = {
  destinatario?: string;
  direccion?: string;
  indicaciones?: string;
  ciudad?: string;
  departamento?: string;
};

function objeto(json: string | null): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const texto = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Un enlace que se puede poner en un href: solo http(s). */
export function enlaceMedusa(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** El envío elegido al cobrar (nombre y precio de Medusa) y la guía si ya salió. */
export function envioDeTienda(json: string | null): EnvioPanel | null {
  const q = objeto(json);
  const nombre = texto(q?.nombre);
  if (!q || !nombre) return null;
  const g = q.guia && typeof q.guia === "object" ? (q.guia as Record<string, unknown>) : null;
  const numero = texto(g?.numero);
  return {
    carrier: nombre,
    priceCop: typeof q.precio === "number" ? q.precio : null,
    deliveryDays: null,
    guia: numero
      ? { numero, url: enlaceMedusa(texto(g?.url)), transportadora: texto(g?.transportadora) ?? null }
      : null,
  };
}

/** La dirección guardada por el cobro (linea1/linea2/nombre) en la forma del panel. */
export function direccionDeTienda(json: string | null): DireccionPanel | null {
  const d = objeto(json);
  if (!d) return null;
  return {
    destinatario: texto(d.nombre),
    direccion: texto(d.linea1),
    indicaciones: texto(d.linea2),
    ciudad: texto(d.ciudad),
    departamento: texto(d.departamento),
  };
}
