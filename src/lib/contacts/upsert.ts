import { and, eq, inArray } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { contacts, optoutRegistry } from "@/lib/db/schema";

export type ContactInput = {
  phone: string;
  name?: string | null;
  email?: string | null;
  customFields?: Record<string, unknown>;
};

export type UpsertResult = {
  inserted: number;
  updated: number;
  /** Contactos nuevos que entraron ya dados de baja porque estaban en el registro de bajas. */
  restoredOptOuts: number;
};

const BATCH = 500;

function chunks<T>(a: T[], n = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

/**
 * Crea o actualiza contactos por teléfono, por lotes de 500.
 * Al actualizar, SOLO se escriben los campos que vienen con valor (un archivo sin
 * columna de nombre no borra el nombre) y los customFields se mezclan.
 * Un contacto nuevo cuyo teléfono está en el registro de bajas entra dado de baja.
 */
export async function upsertContacts(db: DB, orgId: string, rows: ContactInput[]): Promise<UpsertResult> {
  if (rows.length === 0) return { inserted: 0, updated: 0, restoredOptOuts: 0 };

  const existingByPhone = new Map<string, { id: string; customFields: string }>();
  const bajas = new Map<string, Date>();
  for (const part of chunks([...new Set(rows.map((r) => r.phone))])) {
    const existing = await db
      .select({ id: contacts.id, phone: contacts.phone, customFields: contacts.customFields })
      .from(contacts)
      .where(and(eq(contacts.orgId, orgId), inArray(contacts.phone, part)));
    for (const e of existing) if (e.phone) existingByPhone.set(e.phone, { id: e.id, customFields: e.customFields });
    const reg = await db
      .select({ phone: optoutRegistry.phone, createdAt: optoutRegistry.createdAt })
      .from(optoutRegistry)
      .where(and(eq(optoutRegistry.orgId, orgId), inArray(optoutRegistry.phone, part)));
    for (const r of reg) if (r.phone) bajas.set(r.phone, r.createdAt);
  }

  const now = new Date();
  let inserted = 0;
  let updated = 0;
  let restoredOptOuts = 0;

  for (const part of chunks(rows)) {
    db.transaction((tx) => {
      for (const r of part) {
        const found = existingByPhone.get(r.phone);
        const name = r.name?.trim() || null;
        const email = r.email?.trim() || null;
        const custom = r.customFields ?? {};
        if (found) {
          const set: Partial<typeof contacts.$inferInsert> = { updatedAt: now };
          if (name) set.name = name;
          if (email) set.email = email;
          if (Object.keys(custom).length > 0) {
            let current: Record<string, unknown> = {};
            try {
              current = JSON.parse(found.customFields || "{}");
            } catch {
              current = {};
            }
            set.customFields = JSON.stringify({ ...current, ...custom });
          }
          tx.update(contacts).set(set).where(eq(contacts.id, found.id)).run();
          updated++;
        } else {
          const baja = bajas.get(r.phone);
          tx.insert(contacts)
            .values({
              id: `c_${crypto.randomUUID()}`,
              orgId,
              phone: r.phone,
              name,
              email,
              customFields: JSON.stringify(custom),
              optOutAt: baja ?? null,
              createdAt: now,
              updatedAt: now,
            })
            .run();
          inserted++;
          if (baja) restoredOptOuts++;
        }
      }
    });
  }

  return { inserted, updated, restoredOptOuts };
}
