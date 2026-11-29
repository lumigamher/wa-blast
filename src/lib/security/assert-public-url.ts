// Para fetch del servidor hacia URLs que escribe el usuario (gateway custom,
// catálogo HTTP, conectores, imágenes): exige https y que el host resuelva SOLO a
// IPs públicas. Riesgo residual: DNS rebinding entre la validación y el fetch;
// por eso quien llama también usa redirect:"error" y timeout.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class UrlNoPublicaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UrlNoPublicaError";
  }
}

function esIpv4Privada(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && p[2] === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast y reservadas
  );
}

/** Expande un IPv6 a 8 grupos de 16 bits; null si no es válido. */
function expandirIpv6(ip: string): number[] | null {
  let s = ip.toLowerCase().split("%")[0];
  // Cola IPv4 incrustada (::ffff:1.2.3.4)
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const o = v4[1].split(".").map(Number);
    if (o.some((n) => n > 255)) return null;
    s = s.slice(0, s.length - v4[1].length) + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const mitades = s.split("::");
  if (mitades.length > 2) return null;
  const izq = mitades[0] ? mitades[0].split(":") : [];
  const der = mitades.length === 2 && mitades[1] ? mitades[1].split(":") : [];
  const faltan = 8 - izq.length - der.length;
  if (mitades.length === 1 ? izq.length !== 8 : faltan < 0) return null;
  const grupos = [...izq, ...Array(mitades.length === 2 ? faltan : 0).fill("0"), ...der].map((g) => parseInt(g, 16));
  if (grupos.length !== 8 || grupos.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return grupos;
}

export function esIpPrivada(ip: string): boolean {
  if (!ip.includes(":")) return esIpv4Privada(ip);
  const g = expandirIpv6(ip);
  if (!g) return true;
  // IPv4 mapeada (::ffff:a.b.c.d) o compatible (::a.b.c.d)
  const mapeada = g.slice(0, 5).every((n) => n === 0) && (g[5] === 0xffff || g[5] === 0);
  if (mapeada && g.slice(0, 6).some((n) => n !== 0 || g[5] === 0xffff)) {
    return esIpv4Privada(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  if (g.every((n) => n === 0)) return true; // ::
  if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return true; // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

export type AssertPublicUrlOpts = {
  /** Resolvedor DNS inyectable (tests). */
  resolver?: (host: string) => Promise<{ address: string }[]>;
};

/**
 * Lanza UrlNoPublicaError si la URL no es https, apunta a un host interno o
 * resuelve a una IP privada. Devuelve la URL ya parseada.
 */
export async function assertPublicUrl(raw: string, opts: AssertPublicUrlOpts = {}): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new UrlNoPublicaError("La URL no es válida.");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const devLocal = process.env.NODE_ENV !== "production" && u.protocol === "http:" && host === "localhost";
  if (devLocal) return u;
  if (u.protocol !== "https:") throw new UrlNoPublicaError("La URL debe empezar por https://");
  if (u.username || u.password) throw new UrlNoPublicaError("La URL no puede incluir usuario ni contraseña.");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new UrlNoPublicaError("Ese host no está permitido.");
  }
  if (isIP(host)) {
    if (esIpPrivada(host)) throw new UrlNoPublicaError("No se permiten IPs privadas o reservadas.");
    return u;
  }
  let addrs: { address: string }[];
  try {
    addrs = await (opts.resolver ?? ((h) => lookup(h, { all: true })))(host);
  } catch {
    throw new UrlNoPublicaError("No pudimos resolver ese dominio.");
  }
  if (addrs.length === 0) throw new UrlNoPublicaError("No pudimos resolver ese dominio.");
  if (addrs.some((r) => esIpPrivada(r.address))) {
    throw new UrlNoPublicaError("El dominio resuelve a una IP privada.");
  }
  return u;
}

/** Variante que no lanza: `{ ok:false, error }` para server actions y tools. */
export async function checkPublicUrl(
  raw: string,
  opts: AssertPublicUrlOpts = {},
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  try {
    return { ok: true, url: await assertPublicUrl(raw, opts) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "URL no permitida." };
  }
}

/**
 * Lee el cuerpo como texto con tope de bytes (evita respuestas gigantes).
 * Lanza si lo supera.
 */
export async function readTextLimited(res: Response, maxBytes = 2_000_000): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new Error("La respuesta es demasiado grande.");
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("La respuesta es demasiado grande.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
