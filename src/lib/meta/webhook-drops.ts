import { randomUUID } from "node:crypto";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { messageEvents, webhookDrops } from "@/lib/db/schema";

/** Tope del payload guardado: suficiente para diagnosticar, sin inflar la base. */
const MAX_BODY = 10_000;

/**
 * Deja rastro de un webhook que no pasó validación.
 *
 * Nunca lanza: se llama desde la ruta del webhook, que DEBE responder 200 pase
 * lo que pase. Un fallo al registrar no puede convertirse en un fallo de la
 * ruta, porque entonces Meta reintentaría en bucle.
 */
export async function recordWebhookDrop(
  db: DB,
  input: { reason: string; rawBody: string },
): Promise<void> {
  try {
    await db.insert(webhookDrops).values({
      id: randomUUID(),
      reason: input.reason.slice(0, 500),
      rawBody: input.rawBody.slice(0, MAX_BODY),
      createdAt: new Date(),
    });
  } catch {
    // Ver docstring.
  }
}

/** Descartes en las últimas `hours` horas — lo que se muestra en /salud. */
export async function countRecentDrops(db: DB, hours: number): Promise<number> {
  const desde = new Date(Date.now() - hours * 3600 * 1000);
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(webhookDrops)
    .where(gte(webhookDrops.createdAt, desde));
  return Number(row?.n ?? 0);
}

/** Retención corta: los payloads crudos llevan teléfonos y nombres. */
export async function pruneOldDrops(db: DB, days: number): Promise<number> {
  const corte = new Date(Date.now() - days * 24 * 3600 * 1000);
  const rows = await db.delete(webhookDrops).where(lt(webhookDrops.createdAt, corte)).returning({ id: webhookDrops.id });
  return rows.length;
}

/**
 * Descarte de un webhook SIN firma verificada (no hay org confiable): sin payload, con el
 * motivo dedupado (10 min) y un tope global por hora, para que nadie pueda llenar la tabla.
 */
export async function recordUnauthenticatedDrop(db: DB, reason: string): Promise<void> {
  try {
    const r = reason.slice(0, 200);
    const desde10 = new Date(Date.now() - 10 * 60 * 1000);
    const [dup] = await db
      .select({ id: webhookDrops.id })
      .from(webhookDrops)
      .where(and(eq(webhookDrops.reason, r), gte(webhookDrops.createdAt, desde10)))
      .limit(1);
    if (dup) return;
    if ((await countRecentDrops(db, 1)) >= 200) return;
    await db.insert(webhookDrops).values({ id: randomUUID(), reason: r, rawBody: "", createdAt: new Date() });
  } catch {
    // Nunca lanza (ver recordWebhookDrop).
  }
}

/** El gate de dedupe solo necesita días: se purga lo más viejo. Devuelve cuántas filas borró. */
export async function pruneOldMessageEvents(db: DB, days: number): Promise<number> {
  const corte = new Date(Date.now() - days * 24 * 3600 * 1000);
  const rows = await db.delete(messageEvents).where(lt(messageEvents.timestamp, corte)).returning({ id: messageEvents.id });
  return rows.length;
}
