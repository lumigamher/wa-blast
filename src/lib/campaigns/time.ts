/** Colombia no tiene horario de verano: siempre UTC-5. */
export const BOGOTA_TZ = "America/Bogota";
const BOGOTA_OFFSET = "-05:00";

/** "2026-12-01T09:00" (hora escrita en un datetime-local) → ISO del instante en hora Colombia. */
export function bogotaInputToIso(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const d = new Date(`${local}:00${BOGOTA_OFFSET}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Instante → valor para un datetime-local, en hora Colombia. */
export function isoToBogotaInput(iso: string | number | Date | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const shifted = new Date(d.getTime() - 5 * 3600_000);
  return shifted.toISOString().slice(0, 16);
}

/** Para mostrar: siempre en hora Colombia y con la etiqueta. */
export function formatBogota(iso: string | number | Date | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: BOGOTA_TZ })} (hora Colombia)`;
}

/** ¿Está esa hora (escrita en hora Colombia) en el futuro? */
export function isFutureBogota(local: string, nowMs = Date.now()): boolean {
  const iso = bogotaInputToIso(local);
  return iso !== null && new Date(iso).getTime() > nowMs;
}
