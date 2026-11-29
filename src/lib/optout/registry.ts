import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { contacts, optoutRegistry } from "@/lib/db/schema";

type Identity = { phone?: string | null; bsuid?: string | null };

/**
 * Registra una baja en el registro persistente (sobrevive al borrado del contacto).
 * Idempotente. Úsala SIEMPRE que se marque contacts.opt_out_at (palabra clave o manual).
 */
export async function recordOptout(db: DB, orgId: string, id: Identity, at: Date = new Date()): Promise<void> {
  const phone = id.phone?.trim() || null;
  const bsuid = id.bsuid?.trim() || null;
  if (!phone && !bsuid) return;
  const existing = await db
    .select({ id: optoutRegistry.id })
    .from(optoutRegistry)
    .where(
      and(
        eq(optoutRegistry.orgId, orgId),
        or(phone ? eq(optoutRegistry.phone, phone) : undefined, bsuid ? eq(optoutRegistry.bsuid, bsuid) : undefined),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    // Completa el dato que falte sin pisar el existente.
    const [row] = await db.select().from(optoutRegistry).where(eq(optoutRegistry.id, existing[0].id));
    const patch: { phone?: string; bsuid?: string } = {};
    if (!row.phone && phone) patch.phone = phone;
    if (!row.bsuid && bsuid) patch.bsuid = bsuid;
    if (Object.keys(patch).length > 0) {
      await db.update(optoutRegistry).set(patch).where(eq(optoutRegistry.id, row.id)).catch(() => {});
    }
    return;
  }
  await db.insert(optoutRegistry).values({ orgId, phone, bsuid, createdAt: at }).onConflictDoNothing();
}

/** Quita la baja del registro (cuando alguien la revierte a mano). */
export async function clearOptout(db: DB, orgId: string, id: Identity): Promise<void> {
  const phone = id.phone?.trim() || null;
  const bsuid = id.bsuid?.trim() || null;
  if (!phone && !bsuid) return;
  await db
    .delete(optoutRegistry)
    .where(
      and(
        eq(optoutRegistry.orgId, orgId),
        or(phone ? eq(optoutRegistry.phone, phone) : undefined, bsuid ? eq(optoutRegistry.bsuid, bsuid) : undefined),
      ),
    );
}

/**
 * ¿Está dado de baja? Mira el registro Y contacts.opt_out_at (cubre bajas viejas que
 * solo viven en contacts).
 */
export async function isOptedOut(db: DB, orgId: string, id: Identity): Promise<boolean> {
  const phone = id.phone?.trim() || null;
  const bsuid = id.bsuid?.trim() || null;
  if (!phone && !bsuid) return false;
  const [reg] = await db
    .select({ id: optoutRegistry.id })
    .from(optoutRegistry)
    .where(
      and(
        eq(optoutRegistry.orgId, orgId),
        or(phone ? eq(optoutRegistry.phone, phone) : undefined, bsuid ? eq(optoutRegistry.bsuid, bsuid) : undefined),
      ),
    )
    .limit(1);
  if (reg) return true;
  const [c] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, orgId),
        isNotNull(contacts.optOutAt),
        or(phone ? eq(contacts.phone, phone) : undefined, bsuid ? eq(contacts.bsuid, bsuid) : undefined),
      ),
    )
    .limit(1);
  return Boolean(c);
}

/** Filtro SQL: "esta fila de contacts NO está en el registro de bajas". */
export function notInOptoutRegistry(orgId: string): SQL {
  return sql`not exists (select 1 from ${optoutRegistry} where ${optoutRegistry.orgId} = ${orgId} and ((${optoutRegistry.phone} is not null and ${optoutRegistry.phone} = ${contacts.phone}) or (${optoutRegistry.bsuid} is not null and ${optoutRegistry.bsuid} = ${contacts.bsuid})))`;
}

/** Contactos activos de la org: sin baja en contacts y fuera del registro. */
export function activeContactFilter(orgId: string): SQL {
  return and(isNull(contacts.optOutAt), notInOptoutRegistry(orgId)) as SQL;
}

/**
 * Dado un lote de identidades, devuelve los teléfonos y bsuids que están dados de baja
 * (registro o contacts). Usa lotes de 500 para no reventar SQLite.
 */
export async function findOptedOut(
  db: DB,
  orgId: string,
  ids: { phones?: string[]; bsuids?: string[] },
): Promise<{ phones: Set<string>; bsuids: Set<string> }> {
  const phones = new Set<string>();
  const bsuids = new Set<string>();
  const chunk = <T,>(a: T[]) => {
    const out: T[][] = [];
    for (let i = 0; i < a.length; i += 500) out.push(a.slice(i, i + 500));
    return out;
  };
  for (const part of chunk([...new Set(ids.phones ?? [])])) {
    const reg = await db
      .select({ phone: optoutRegistry.phone })
      .from(optoutRegistry)
      .where(and(eq(optoutRegistry.orgId, orgId), inArray(optoutRegistry.phone, part)));
    for (const r of reg) if (r.phone) phones.add(r.phone);
    const cs = await db
      .select({ phone: contacts.phone })
      .from(contacts)
      .where(and(eq(contacts.orgId, orgId), isNotNull(contacts.optOutAt), inArray(contacts.phone, part)));
    for (const r of cs) if (r.phone) phones.add(r.phone);
  }
  for (const part of chunk([...new Set(ids.bsuids ?? [])])) {
    const reg = await db
      .select({ bsuid: optoutRegistry.bsuid })
      .from(optoutRegistry)
      .where(and(eq(optoutRegistry.orgId, orgId), inArray(optoutRegistry.bsuid, part)));
    for (const r of reg) if (r.bsuid) bsuids.add(r.bsuid);
    const cs = await db
      .select({ bsuid: contacts.bsuid })
      .from(contacts)
      .where(and(eq(contacts.orgId, orgId), isNotNull(contacts.optOutAt), inArray(contacts.bsuid, part)));
    for (const r of cs) if (r.bsuid) bsuids.add(r.bsuid);
  }
  return { phones, bsuids };
}
