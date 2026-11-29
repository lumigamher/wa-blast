/**
 * Ruta interna a la que volver tras iniciar sesión (`?next=`). Solo se acepta una
 * ruta relativa del propio sitio: empieza por "/" y no por "//" ni "/\\" (que el
 * navegador interpreta como otro dominio). Cualquier otra cosa se descarta.
 */
export function safeNext(value: string | null | undefined): string | null {
  if (!value || typeof value !== "string") return null;
  if (value.length > 500) return null;
  if (!value.startsWith("/")) return null;
  if (value.startsWith("//") || value.startsWith("/\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

/** Destino tras autenticarse: el `next` válido o /panel. */
export function nextOrPanel(value: string | null | undefined): string {
  return safeNext(value) ?? "/panel";
}

/** Enlace a /login conservando el destino (solo si es válido). */
export function loginHref(next: string | null | undefined): string {
  const n = safeNext(next);
  return n ? `/login?next=${encodeURIComponent(n)}` : "/login";
}
