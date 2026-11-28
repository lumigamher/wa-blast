import { DEPARTAMENTOS, MUNICIPIOS, type Departamento } from "./colombia-municipios";
import type { CarrierQuote, ShippingProvider, ShippingQuoteInput } from "./types";

/**
 * Envia.com — cotiza con las transportadoras de Colombia (Coordinadora,
 * Servientrega, Interrapidísimo, TCC…). Mismo esquema que usa la tienda
 * luladev (apps/backend/src/modules/envia/cliente.ts):
 * - Las ciudades van por su código DANE de 8 dígitos y los departamentos por
 *   el código de 2 letras de Envia.
 * - POST /locate {city, state, country:"CO"} traduce la ciudad, sin llave.
 *   Devuelve el nombre corto («CARTAGENA» por «Cartagena de Indias») y a veces
 *   otra ciudad parecida: solo se acepta si el nombre cuadra.
 * - POST /ship/rate/ con `Authorization: Bearer`, una transportadora a la vez.
 *   El código DANE va también como postalCode (verificado en vivo).
 */

const API = "https://api.envia.com";
const API_PRUEBAS = "https://api-test.envia.com";
const ESPERA_MS = 6000;
/** Fuera de esto no es una tarifa de envío: es un error de Envia. */
const PRECIO_MIN = 3000;
const PRECIO_MAX = 500_000;
export const TRANSPORTADORAS_POR_DEFECTO = ["coordinadora", "servientrega", "interRapidisimo", "tcc"];

const llano = (t: string) =>
  t
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** «Bogotá», «Bogotá D.C.» y «bogota, d.c.» son la misma ciudad. */
const ciudadLlana = (t: string) => llano(t).replace(/ d c$/, "");

/** Los códigos de departamento de Envia (queries.envia.com/state?country_code=CO). */
const CODIGO_ENVIA: Record<string, string> = {
  amazonas: "AM", antioquia: "AN", arauca: "AR", atlantico: "AT", bogota: "DC",
  bolivar: "BL", boyaca: "BY", caldas: "CL", caqueta: "CA", casanare: "CS",
  cauca: "CU", cesar: "CE", choco: "CH", cordoba: "CO", cundinamarca: "CN",
  guainia: "GU", guaviare: "GA", huila: "HU", "la guajira": "LG", magdalena: "MA",
  meta: "ME", narino: "NA", "norte de santander": "NS", putumayo: "PU", quindio: "QU",
  risaralda: "RI", "san andres y providencia": "SA", santander: "SN", sucre: "SU",
  tolima: "TO", "valle del cauca": "VC", vaupes: "VA", vichada: "VI",
};

/** Como la gente las llama, no como las nombra el DANE. */
const APODOS: Record<string, [string, Departamento]> = {
  bogota: ["Bogotá, D.C.", "Bogotá, D.C."],
  cali: ["Santiago de Cali", "Valle del Cauca"],
  cartagena: ["Cartagena de Indias", "Bolívar"],
  cucuta: ["San José de Cúcuta", "Norte de Santander"],
  tumaco: ["San Andrés de Tumaco", "Nariño"],
};

type Municipio = { ciudad: string; departamento: Departamento; llana: string };
const TODOS: Municipio[] = DEPARTAMENTOS.flatMap((d) =>
  MUNICIPIOS[d].map((ciudad) => ({ ciudad, departamento: d, llana: ciudadLlana(ciudad) })),
);

/** ¿Las palabras de `parte` van seguidas dentro de `todo`? */
function contiene(todo: string, parte: string): boolean {
  const a = todo.split(" ");
  const b = parte.split(" ").filter(Boolean);
  if (!b.length || b.length > a.length) return false;
  for (let i = 0; i + b.length <= a.length; i++) if (b.every((w, k) => a[i + k] === w)) return true;
  return false;
}

export type Destino = { ciudad: string; departamento: Departamento; estado: string };
export type DestinoAmbiguo = { ambigua: true; departamentos: Departamento[] };

/**
 * Traduce lo que escribió el cliente («medellin», «Barbosa, Santander») a la
 * ciudad oficial del DANE y el código de Envia de su departamento.
 */
export function resolverDestino(texto: string, departamento?: string): Destino | DestinoAmbiguo | null {
  const [ciudadTxt, deptoEscrito] = texto.split(",").map((t) => t.trim());
  const deptoTxt = departamento?.trim() || deptoEscrito;
  const ciudad = ciudadLlana(ciudadTxt ?? "");
  if (!ciudad) return null;
  const depto = deptoTxt ? ciudadLlana(deptoTxt) : "";

  let candidatos = TODOS.filter((m) => m.llana === ciudad);
  if (!candidatos.length && APODOS[ciudad]) {
    const [oficial, d] = APODOS[ciudad];
    candidatos = TODOS.filter((m) => m.ciudad === oficial && m.departamento === d);
  }
  if (!candidatos.length) candidatos = TODOS.filter((m) => contiene(m.llana, ciudad));
  if (depto) {
    // Exacto primero: «Cauca» no debe incluir «Valle del Cauca» ni «Santander» a «Norte de Santander».
    const exactos = candidatos.filter((m) => ciudadLlana(m.departamento) === depto);
    candidatos = exactos.length ? exactos : candidatos.filter((m) => contiene(ciudadLlana(m.departamento), depto));
  }
  if (!candidatos.length) return null;
  if (candidatos.length > 1) return { ambigua: true, departamentos: [...new Set(candidatos.map((m) => m.departamento))] };
  const [m] = candidatos;
  const estado = CODIGO_ENVIA[ciudadLlana(m.departamento)];
  return estado ? { ciudad: m.ciudad, departamento: m.departamento, estado } : null;
}

type Tarifa = {
  carrier?: unknown;
  carrierDescription?: unknown;
  totalPrice?: unknown;
  currency?: unknown;
  deliveryEstimate?: unknown;
  deliveryDate?: { dateDifference?: unknown; timeUnit?: unknown } | null;
};

/** Se cobra el envío redondeado hacia arriba a los cien pesos, como en la tienda. */
const aCien = (n: number) => Math.ceil(n / 100) * 100;

function diasDe(t: Tarifa): number | null {
  const d = Number(t.deliveryDate?.dateDifference);
  if (/^days?$/.test(String(t.deliveryDate?.timeUnit)) && Number.isFinite(d) && d > 0) return d;
  const texto = String(t.deliveryEstimate ?? "");
  if (/siguiente/i.test(texto)) return 1;
  // «2-4 días»: se promete lo más largo.
  const ultimo = Number(texto.match(/\d+/g)?.at(-1));
  if (!Number.isFinite(ultimo) || ultimo <= 0) return null;
  // «24 horas» es un día, no veinticuatro.
  return /hora/i.test(texto) ? Math.ceil(ultimo / 24) : ultimo;
}

const precioValido = (t: Tarifa): t is Tarifa & { totalPrice: number } =>
  typeof t.totalPrice === "number" &&
  Number.isFinite(t.totalPrice) &&
  t.currency === "COP" &&
  t.totalPrice >= PRECIO_MIN &&
  t.totalPrice <= PRECIO_MAX;

export type EnviaOptions = {
  apiKey: string;
  /** Código DANE de 8 dígitos de la ciudad de origen (Bogotá = 11001000). */
  originCityCode: string;
  /** Código de Envia del departamento de origen (Bogotá = DC). */
  originState: string;
  /** Nombres de Envia; vacío = las cuatro de siempre. */
  carriers?: string[];
  /** Servidores de prueba de Envia (tarifas simuladas). */
  sandbox?: boolean;
  /** Solo para pruebas. */
  pedir?: Pedir;
};

type Pedir = (url: string, init?: RequestInit) => Promise<Response>;
const pedirReal: Pedir = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(ESPERA_MS) });

/** Código DANE de 8 dígitos según Envia, o null si no la ubica o devuelve otra ciudad. */
async function ubicar(d: Destino, api: string, pedir: Pedir): Promise<string | null> {
  const r = await pedir(`${api}/locate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ city: d.ciudad, state: d.estado, country: "CO" }),
  });
  if (!r.ok) return null;
  const j = (await r.json().catch(() => null)) as { city?: unknown; name?: unknown } | null;
  return typeof j?.city === "string" && /^\d{8}$/.test(j.city) && contiene(ciudadLlana(d.ciudad), ciudadLlana(String(j.name ?? "")))
    ? j.city
    : null;
}

/** Para guardar la configuración: la ciudad de origen escrita por nombre, con sus códigos. */
export async function ubicarOrigen(
  texto: string,
  o: { sandbox?: boolean; pedir?: Pedir } = {},
): Promise<{ originCityName: string; originCityCode: string; originState: string } | { error: string }> {
  const d = resolverDestino(texto);
  if (!d) return { error: `No encontré "${texto}" entre los municipios de Colombia.` };
  if ("ambigua" in d)
    return { error: `"${texto}" existe en varios departamentos (${d.departamentos.join(", ")}): escribe «ciudad, departamento».` };
  try {
    const codigo = await ubicar(d, o.sandbox ? API_PRUEBAS : API, o.pedir ?? pedirReal);
    if (!codigo) return { error: `Envia no reconoce "${d.ciudad}" como ciudad de origen.` };
    return { originCityName: d.ciudad, originCityCode: codigo, originState: d.estado };
  } catch {
    return { error: "Envia no respondió. Intenta de nuevo en un momento." };
  }
}

export function makeEnviaShipping(o: EnviaOptions): ShippingProvider {
  const api = o.sandbox ? API_PRUEBAS : API;
  const pedir = o.pedir ?? pedirReal;
  const carriers = o.carriers?.filter(Boolean).length ? o.carriers : TRANSPORTADORAS_POR_DEFECTO;

  async function tarifas(cuerpo: object, carrier: string): Promise<Tarifa[]> {
    const r = await pedir(`${api}/ship/rate/`, {
      method: "POST",
      headers: { authorization: `Bearer ${o.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ ...cuerpo, shipment: { type: 1, carrier } }),
    });
    const j = (await r.json().catch(() => null)) as { meta?: unknown; data?: Tarifa[] } | null;
    if (!r.ok || j?.meta === "error" || !Array.isArray(j?.data)) throw new Error(`${carrier}: ${r.status}`);
    return j.data;
  }

  return {
    async quote(input: ShippingQuoteInput): Promise<CarrierQuote[]> {
      try {
        const destino = resolverDestino(input.destinationCityName, input.destinationDepartment);
        if (!destino || "ambigua" in destino) return [];
        const ciudad = await ubicar(destino, api, pedir);
        if (!ciudad) return [];
        const origen = input.originCityCode?.trim() || o.originCityCode;
        const direccion = (c: string, estado: string, nombre: string) => ({
          name: nombre, phone: "3000000000", street: "Por confirmar",
          city: c, state: estado, country: "CO", postalCode: c,
        });
        const cuerpo = {
          origin: direccion(origen, o.originState, "Remitente"),
          destination: direccion(ciudad, destino.estado, "Comprador"),
          packages: [
            {
              type: "box",
              content: "Productos",
              amount: 1,
              declaredValue: Math.round(input.declaredValueCop),
              lengthUnit: "CM",
              weightUnit: "KG",
              // Envia cobra desde 1 kg, en décimas.
              weight: Math.max(1, Math.ceil(input.pkg.pesoFacturableKg * 10) / 10),
              dimensions: {
                length: Math.ceil(input.pkg.lengthCm),
                width: Math.ceil(input.pkg.widthCm),
                height: Math.ceil(input.pkg.heightCm),
              },
            },
          ],
          settings: { currency: "COP" },
        };
        const resultados = await Promise.allSettled(carriers.map((c) => tarifas(cuerpo, c)));
        const mejor = new Map<string, CarrierQuote>();
        for (const r of resultados) {
          if (r.status !== "fulfilled") continue;
          for (const t of r.value) {
            const clave = String(t.carrier ?? "").trim();
            if (!clave || !precioValido(t)) continue;
            const q: CarrierQuote = {
              carrier: String(t.carrierDescription ?? "").trim() || clave,
              service: "Estándar",
              priceCop: aCien(t.totalPrice),
              deliveryDays: diasDe(t),
            };
            const antes = mejor.get(clave);
            if (!antes || q.priceCop < antes.priceCop) mejor.set(clave, q);
          }
        }
        return [...mejor.values()].sort((a, b) => a.priceCop - b.priceCop);
      } catch {
        // NUNCA lanza: el turno del agente no debe romperse.
        return [];
      }
    },
  };
}
