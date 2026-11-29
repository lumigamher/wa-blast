export const CALLS_TZ = "America/Bogota";

const MISSED = new Set(["missed", "rejected", "failed"]);

export function isMissedStatus(status: string): boolean {
  return MISSED.has(status);
}

/** Clave de día (YYYY-MM-DD) en hora de Colombia, sin depender de la zona del servidor. */
function dayKey(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: CALLS_TZ });
}

export function dayLabel(d: Date, now: Date = new Date()): string {
  const key = dayKey(d);
  if (key === dayKey(now)) return "Hoy";
  if (key === dayKey(new Date(now.getTime() - 24 * 3600 * 1000))) return "Ayer";
  return d.toLocaleDateString("es-CO", { day: "2-digit", month: "long", year: "numeric", timeZone: CALLS_TZ });
}

export function callStatusLabel(call: { status: string; direction: "in" | "out" }): string {
  if (call.status === "ringing" || call.status === "connected") return "En curso";
  if (isMissedStatus(call.status)) return call.direction === "out" ? "No contestó" : "Perdida";
  return call.direction === "out" ? "Saliente" : "Contestada";
}

export type CallFilters = { status?: string; direction?: string; q?: string };

/** URL de un filtro conservando los demás (q, status, direction). `undefined` limpia ese campo. */
export function filterHref(current: CallFilters, change: Partial<CallFilters>): string {
  const next = { ...current, ...change };
  const sp = new URLSearchParams();
  if (next.status) sp.set("status", next.status);
  if (next.direction) sp.set("direction", next.direction);
  if (next.q) sp.set("q", next.q);
  const qs = sp.toString();
  return qs ? `/llamadas?${qs}` : "/llamadas";
}
