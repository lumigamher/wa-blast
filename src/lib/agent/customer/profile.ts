import { and, desc, eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { contacts, conversations, orders } from "@/lib/db/schema";

const KNOWN: Record<string, "name" | "city" | "email" | "company" | "birthday" | "notes"> = {
  nombre: "name",
  name: "name",
  ciudad: "city",
  city: "city",
  email: "email",
  correo: "email",
  empresa: "company",
  company: "company",
  cumpleanos: "birthday",
  cumpleaños: "birthday",
  birthday: "birthday",
  notas: "notes",
  notes: "notes",
};

/**
 * Listas que se acumulan atención tras atención (no se pisan): lo que le gusta
 * al cliente y cómo prefiere que lo atiendan. Viven en contacts.data_json.
 */
const LISTAS: Record<string, ListaFicha> = {
  intereses: "intereses",
  interes: "intereses",
  interés: "intereses",
  gustos: "intereses",
  preferencias: "preferencias",
  preferencia: "preferencias",
};
export type ListaFicha = "intereses" | "preferencias";
export const LISTAS_FICHA: ListaFicha[] = ["intereses", "preferencias"];
/** Tope por lista: los más viejos salen primero. */
const MAX_ITEMS_LISTA = 12;
const MAX_LEN_ITEM = 80;

export function esClaveConocida(k: string): boolean {
  const key = k.trim().toLowerCase();
  return key in KNOWN || key in LISTAS;
}

function parseData(dataJson: string | null | undefined): Record<string, unknown> {
  try {
    const d = JSON.parse(dataJson ?? "{}");
    return d && typeof d === "object" && !Array.isArray(d) ? (d as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Intereses y preferencias guardados en la ficha, ya limpios. */
export function leerListasFicha(dataJson: string | null | undefined): Record<ListaFicha, string[]> {
  const d = parseData(dataJson);
  const out = { intereses: [], preferencias: [] } as Record<ListaFicha, string[]>;
  for (const lista of LISTAS_FICHA) {
    const v = d[lista];
    if (Array.isArray(v)) out[lista] = v.map((x) => limpiarDato(x, MAX_LEN_ITEM)).filter(Boolean);
  }
  return out;
}

/** Une sin duplicados (sin distinguir mayúsculas); lo nuevo queda al final y manda el tope. */
export function unirLista(actual: string[], nuevos: string[]): string[] {
  const out = [...actual];
  for (const n of nuevos) {
    const v = limpiarDato(n, MAX_LEN_ITEM);
    if (!v) continue;
    const i = out.findIndex((x) => x.toLowerCase() === v.toLowerCase());
    if (i >= 0) out.splice(i, 1);
    out.push(v);
  }
  return out.slice(-MAX_ITEMS_LISTA);
}

function aItems(raw: unknown): string[] {
  const partes = Array.isArray(raw) ? raw : String(raw).split(/[,;\n]+/);
  return partes.map((x) => String(x));
}

/** Largo máximo por campo (nombre 80, notas 300...). */
const MAX_LEN: Record<string, number> = { name: 80, city: 80, email: 120, company: 120, birthday: 40, notes: 300 };

/** Quita saltos de línea y caracteres de control, colapsa espacios y recorta. */
export function limpiarDato(raw: unknown, max: number): string {
  const t = String(raw)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? t.slice(0, max).trimEnd() : t;
}

export async function saveContactFacts(
  db: DB,
  orgId: string,
  contactId: string,
  campos: Record<string, string | number | string[]>,
): Promise<void> {
  const [c] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)));
  if (!c) return;

  const set: Record<string, unknown> = {};
  const data = parseData(c.dataJson);
  const listas = leerListasFicha(c.dataJson);
  let cambiaronListas = false;

  for (const [k, raw] of Object.entries(campos)) {
    const lista = LISTAS[k.trim().toLowerCase()];
    if (lista) {
      const unida = unirLista(listas[lista], aItems(raw));
      if (unida.join("\u0000") !== listas[lista].join("\u0000")) {
        listas[lista] = unida;
        cambiaronListas = true;
      }
      continue;
    }
    if (Array.isArray(raw)) continue;
    // Solo las claves que el código espera: nada de claves arbitrarias que luego se inyectan al prompt.
    const col = KNOWN[k.trim().toLowerCase()];
    if (!col) continue;
    const v = limpiarDato(raw, MAX_LEN[col]);
    if (!v) continue;
    set[col] = v;
  }

  if (cambiaronListas) set.dataJson = JSON.stringify({ ...data, ...listas });
  if (Object.keys(set).length === 0) return;
  await db
    .update(contacts)
    .set(set)
    .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)));
}

export async function buildCustomerProfile(
  db: DB,
  orgId: string,
  conversationId: string,
): Promise<string> {
  const [conv] = await db
    .select({ contactId: conversations.contactId })
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.orgId, orgId)));
  if (!conv?.contactId) return "";

  const [c] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, conv.contactId), eq(contacts.orgId, orgId)));
  if (!c) return "";

  const lines: string[] = [];
  const datos = [
    c.name && `nombre: ${limpiarDato(c.name, MAX_LEN.name)}`,
    c.city && `ciudad: ${limpiarDato(c.city, MAX_LEN.city)}`,
    c.email && `email: ${limpiarDato(c.email, MAX_LEN.email)}`,
    c.company && `empresa: ${limpiarDato(c.company, MAX_LEN.company)}`,
    c.notes && `notas: ${limpiarDato(c.notes, MAX_LEN.notes)}`,
  ].filter(Boolean) as string[];

  // Datos viejos del data_json (antes se guardaban claves libres) se siguen leyendo.
  const data = parseData(c.dataJson);
  for (const [k, v] of Object.entries(data)) {
    if ((LISTAS_FICHA as string[]).includes(k) || Array.isArray(v) || (v && typeof v === "object")) continue;
    datos.push(`${limpiarDato(k, 40)}: ${limpiarDato(v, 120)}`);
  }
  if (datos.length) lines.push("Cliente: " + datos.join(" · "));
  const listas = leerListasFicha(c.dataJson);
  if (listas.intereses.length) lines.push("Intereses: " + listas.intereses.join(", "));
  if (listas.preferencias.length) lines.push("Preferencias: " + listas.preferencias.join(", "));

  const ords = await db
    .select()
    .from(orders)
    .where(and(eq(orders.orgId, orgId), eq(orders.contactId, conv.contactId)))
    .orderBy(desc(orders.createdAt))
    .limit(5);

  const addrs: string[] = [];
  for (const o of ords) {
    if (!o.shippingAddressJson) continue;
    try {
      const a = JSON.parse(o.shippingAddressJson) as Record<string, string>;
      // Los cobros de la tienda guardan la calle en linea1/linea2, no en direccion.
      const calle = a.direccion || [a.linea1, a.linea2].filter(Boolean).join(" ");
      const t = [calle, a.ciudad].filter(Boolean).join(", ");
      if (t && !addrs.includes(t)) addrs.push(t);
    } catch {}
  }
  if (addrs.length) lines.push("Direcciones conocidas: " + addrs.slice(0, 3).join(" | "));

  const pays = ords.map((o) => o.paymentMethod).filter(Boolean) as string[];
  if (pays.length) lines.push("Medio de pago habitual: " + pays[0]);

  if (ords.length) {
    lines.push(
      "Pedidos recientes: " +
        ords
          .map((o) => `#${o.id.slice(-6).toUpperCase()} ($${o.totalCop.toLocaleString("es-CO")}, ${o.status})`)
          .join(", "),
    );
  }

  const block = lines.join("\n");
  return block.length > 1500 ? block.slice(0, 1497) + "…" : block;
}
