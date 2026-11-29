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

export function esClaveConocida(k: string): boolean {
  return k.trim().toLowerCase() in KNOWN;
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
  campos: Record<string, string | number>,
): Promise<void> {
  const [c] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)));
  if (!c) return;

  const set: Record<string, unknown> = {};

  for (const [k, raw] of Object.entries(campos)) {
    // Solo las claves que el código espera: nada de claves arbitrarias que luego se inyectan al prompt.
    const col = KNOWN[k.trim().toLowerCase()];
    if (!col) continue;
    const v = limpiarDato(raw, MAX_LEN[col]);
    if (!v) continue;
    set[col] = v;
  }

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

  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(c.dataJson ?? "{}");
  } catch {
    data = {};
  }

  for (const [k, v] of Object.entries(data)) datos.push(`${limpiarDato(k, 40)}: ${limpiarDato(v, 120)}`);
  if (datos.length) lines.push("Cliente: " + datos.join(" · "));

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
