import { matchesMagicBytes } from "@/lib/media/magic-bytes";

export type MediaKind = "image" | "audio" | "video" | "document";

const MB = 1024 * 1024;

/** Tope de envío por la server action (bodySizeLimit en next.config.ts, base64 pesa ~33 % más). */
export const MAX_ENVIO_BYTES = 25 * MB;

/** Topes de WhatsApp por tipo; el documento llega a 100 MB pero aquí lo limita el envío. */
export const TOPES_WHATSAPP: Record<MediaKind, number> = {
  image: 5 * MB,
  audio: 16 * MB,
  video: 16 * MB,
  document: 100 * MB,
};

const NOMBRE: Record<MediaKind, string> = {
  image: "imagen",
  audio: "audio",
  video: "video",
  document: "documento",
};

/** Tope efectivo en bytes del archivo original (antes del base64). */
export function topeBytes(kind: MediaKind): number {
  // El base64 infla ~4/3: el archivo crudo debe caber en el cuerpo de la action.
  return Math.min(TOPES_WHATSAPP[kind], Math.floor((MAX_ENVIO_BYTES * 3) / 4));
}

export function formatearMB(bytes: number): string {
  return `${Math.round(bytes / MB)} MB`;
}

/** Mensaje de error si el tamaño no es válido para ese tipo; null si cabe. */
export function errorDeTamano(kind: MediaKind, bytes: number): string | null {
  if (bytes <= 0) return "El archivo está vacío.";
  const tope = topeBytes(kind);
  if (bytes > tope) {
    return `El ${NOMBRE[kind]} pesa demasiado: el máximo es ${formatearMB(tope)}.`;
  }
  return null;
}

/** El mime declarado debe corresponder al tipo de envío. */
export function mimeCoincideConTipo(kind: MediaKind, mime: string): boolean {
  const m = mime.toLowerCase();
  if (kind === "document") return m.length > 0;
  return m.startsWith(`${kind}/`);
}

/**
 * Validación de un adjunto ya decodificado: tamaño, coherencia mime/tipo y
 * firma real del archivo. Devuelve el mensaje de error o null.
 */
export function validarAdjunto(input: { kind: MediaKind; mime: string; bytes: Uint8Array }): string | null {
  const tam = errorDeTamano(input.kind, input.bytes.byteLength);
  if (tam) return tam;
  if (!mimeCoincideConTipo(input.kind, input.mime)) {
    return "El tipo de archivo no coincide con lo que intentas enviar.";
  }
  if (!matchesMagicBytes(input.mime.toLowerCase(), input.bytes.subarray(0, 16))) {
    return "El contenido del archivo no corresponde a su formato.";
  }
  return null;
}

/** Decodifica base64 sin lanzar; null si es inválido. */
export function decodificarBase64(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
