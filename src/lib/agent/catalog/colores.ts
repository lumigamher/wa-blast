/**
 * Los catálogos nombran los colores con nombres comerciales ("Glaciar",
 * "Borgoña", "Medianoche") y el cliente pide colores comunes ("azul", "lila").
 * Este diccionario le da al modelo una idea de cómo se ve cada nombre comercial
 * para que ofrezca el más parecido en vez de decir "no hay".
 *
 * Las claves van sin tildes y en minúsculas; se buscan como palabra dentro del
 * nombre de la variante. Es orientativo: el modelo igual manda la foto.
 */
const PARECIDOS: [RegExp, string][] = [
  [/\b(glaciar|glacier)\b/, "azul muy claro, celeste"],
  [/\b(sierra|cielo|sky|celeste)\b/, "azul claro"],
  [/\b(pacifico|pacific|oceano|ocean|cobalto|marino|navy)\b/, "azul"],
  [/\b(indigo|ultramar)\b/, "azul oscuro tirando a morado"],
  [/\b(medianoche|midnight)\b/, "azul muy oscuro, casi negro"],
  [/\b(lavanda|lavender|lila|lilac|orquidea|orchid)\b/, "lila, morado claro"],
  [/\b(morado|purpura|purple|violeta|violet|amatista|uva)\b/, "morado"],
  [/\b(borgona|burgundy|vino|merlot|cereza|cherry|granate)\b/, "vino tinto, rojo oscuro, morado rojizo"],
  [/\b(coral|salmon|durazno|melocoton|peach)\b/, "naranja rosado"],
  [/\b(rosa|rosado|pink|blush|rubor|fucsia|magenta)\b/, "rosado"],
  [/\b(rojo|red|carmesi|escarlata)\b/, "rojo"],
  [/\b(naranja|orange|cobre|copper|mandarina)\b/, "naranja"],
  [/\b(oro|dorado|gold|champan|champagne)\b/, "dorado"],
  [/\b(amarillo|yellow|limon|mostaza)\b/, "amarillo"],
  [/\b(salvia|sage|menta|mint|pistacho)\b/, "verde claro"],
  [/\b(alpino|alpine|bosque|forest|oliva|olive|esmeralda|emerald|verde|green)\b/, "verde"],
  [/\b(turquesa|teal|aguamarina|cian|cyan)\b/, "verde azulado, turquesa"],
  [/\b(plata|plateado|silver|platino)\b/, "gris claro, plateado"],
  [/\b(grafito|graphite|carbon|charcoal|espacial|space|titanio negro)\b/, "gris oscuro"],
  [/\b(niebla|mist|fog|humo|smoke|nube|cloud)\b/, "gris claro"],
  [/\b(titanio natural|natural)\b/, "gris beige"],
  [/\b(desierto|desert|arena|sand|beige|crema|cream|hueso|marfil|ivory|lino)\b/, "beige"],
  [/\b(estelar|starlight|perla|pearl|nieve|snow|blanco|white|titanio blanco)\b/, "blanco"],
  [/\b(obsidiana|obsidian|onix|onyx|azabache|negro|black|noche)\b/, "negro"],
  [/\b(cafe|marron|brown|chocolate|moca|mocha|caramelo)\b/, "café"],
];

function normalizar(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

/** "Glaciar" → "azul muy claro, celeste"; null si no reconoce ningún color. */
export function colorParecido(nombre: string): string | null {
  const n = normalizar(nombre);
  const hallados: string[] = [];
  for (const [re, parecido] of PARECIDOS) {
    if (re.test(n) && !hallados.includes(parecido)) hallados.push(parecido);
  }
  return hallados.length ? hallados.join(" / ") : null;
}

/** Colores comunes que el cliente escribe y que casi nunca están literales en el nombre del producto. */
const COLOR_CLIENTE =
  /^(color(es)?|azul(es|ito|ita)?|celeste|lila|morad[oa]s?|violeta|rosad[oa]s?|rosa|fucsia|roj[oa]s?|vinotinto|vino|verdes?|negr[oa]s?|blanc[oa]s?|gris(es)?|amarill[oa]s?|naranja|dorad[oa]s?|platead[oa]s?|beige|cafe|marron|turquesa|tornasol|de|en)$/;

/**
 * Quita los colores comunes de una búsqueda ("iPhone 18 Pro Max lila" →
 * "iPhone 18 Pro Max"), conservando el resto tal cual lo escribió el cliente.
 */
export function quitarColores(query: string): string {
  const palabras = query.trim().split(/\s+/);
  const quedan = palabras.filter((p) => !COLOR_CLIENTE.test(normalizar(p).replace(/[^a-z]/g, "")));
  // Si solo quedaban conectores ("de", "en") o nada, no hay búsqueda útil.
  return quedan.length && quedan.length < palabras.length ? quedan.join(" ") : quedan.length ? query.trim() : "";
}
