/**
 * Fechas y horas siempre en hora de Colombia, sin importar la zona del
 * servidor (el render en el VPS salía en otra zona y el cliente hidrataba distinto).
 */
export const TZ_BOGOTA = "America/Bogota";

const horaFmt = new Intl.DateTimeFormat("es-CO", {
  timeZone: TZ_BOGOTA,
  hour: "2-digit",
  minute: "2-digit",
});
const claveDiaFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ_BOGOTA,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function horaBogota(date: Date): string {
  return horaFmt.format(date);
}

/** "2026-11-29" en hora de Colombia: clave estable para agrupar por día. */
export function claveDiaBogota(date: Date): string {
  return claveDiaFmt.format(date);
}

export function fechaBogota(date: Date, opts: Intl.DateTimeFormatOptions): string {
  return date.toLocaleDateString("es-CO", { timeZone: TZ_BOGOTA, ...opts });
}

/** "Hoy", "Ayer" o la fecha larga, siempre contando los días en Bogotá. */
export function etiquetaDiaBogota(date: Date, ahora = new Date()): string {
  const clave = claveDiaBogota(date);
  if (clave === claveDiaBogota(ahora)) return "Hoy";
  if (clave === claveDiaBogota(new Date(ahora.getTime() - 86_400_000))) return "Ayer";
  return fechaBogota(date, { weekday: "long", day: "numeric", month: "long" });
}
