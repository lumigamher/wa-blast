/** Mayúsculas, sin tildes, sin signos y con espacios colapsados. */
function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9Ñ]+/g, " ")
    .trim();
}

/**
 * Palabras demasiado comunes en frases normales ("quiero cancelar mi pedido"): solo
 * cuentan si el mensaje ES la palabra, no si empieza con ella. (Las orgs que ya la
 * tienen guardada como palabra de baja la conservan.)
 */
const SOLO_EXACTA = new Set(["CANCELAR"]);

const MAX_PALABRAS_CON_COLA = 3;

/**
 * Hay baja solo si el mensaje (sin signos ni tildes, en mayúsculas) es exactamente la
 * palabra clave, o empieza con ella y tiene como máximo 3 palabras ("STOP por favor").
 */
export function matchOptOut(body: string, keywords: string[]): boolean {
  const text = norm(body);
  if (!text) return false;
  const compact = text.replace(/ /g, "");
  const words = text.split(" ");
  for (const kw of keywords) {
    const k = norm(kw);
    if (!k) continue;
    if (compact === k.replace(/ /g, "")) return true;
    if (SOLO_EXACTA.has(k)) continue;
    if (words.length <= MAX_PALABRAS_CON_COLA && (text === k || text.startsWith(`${k} `))) return true;
  }
  return false;
}
