import { parsePhoneNumberFromString } from "libphonenumber-js";

/**
 * Teléfono legible para la vista: "+573001112233" -> "+57 300 111 2233".
 * Solo presentación; si no se puede interpretar se devuelve tal cual.
 */
export function formatPhoneDisplay(phone: string | null | undefined): string {
  if (!phone) return "";
  const raw = phone.trim();
  const conMas = raw.startsWith("+") ? raw : /^\d{8,15}$/.test(raw) ? `+${raw}` : raw;
  try {
    const p = parsePhoneNumberFromString(conMas);
    if (p?.isPossible()) {
      const n = p.nationalNumber;
      // Colombia: +57 300 111 2233 (la librería agrupa 3-7).
      if (p.countryCallingCode === "57" && n.length === 10) {
        return `+57 ${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
      }
      return p.formatInternational();
    }
  } catch {
    /* se devuelve el crudo */
  }
  return raw;
}
