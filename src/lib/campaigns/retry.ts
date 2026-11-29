import { and, eq, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { campaignRecipients } from "@/lib/db/schema";
import type { CreateCampaignInput } from "./create";

type FailedRow = {
  contactId: string | null;
  phone: string | null;
  bsuid: string | null;
  name: string | null;
  params: string;
};

/** Reconstruye los destinatarios de un reintento a partir de las filas fallidas (incluye bsuid). */
export function failedRowsToRecipients(rows: FailedRow[]): CreateCampaignInput["recipients"] {
  return rows.map((r) => ({
    contactId: r.contactId ?? undefined,
    phone: r.phone,
    bsuid: r.bsuid,
    name: r.name,
    params: JSON.parse(r.params) as Record<string, string>,
  }));
}

/** Texto con el que el cron marca las filas que quedaron "en el aire" (pudieron salir). */
export const INTERRUPTED_PREFIX = "Envío interrumpido";

/** Fallo dudoso: la fila se interrumpió o expiró; Meta pudo haberla enviado igual. */
export function isDoubtfulError(error: string | null | undefined): boolean {
  if (!error) return false;
  return error.startsWith(INTERRUPTED_PREFIX) || /time-?out|timed out|aborted|ETIMEDOUT|ECONNRESET/i.test(error);
}

const OPTED_OUT_ERROR = "El contacto se dio de baja";

type RecipientRow = typeof campaignRecipients.$inferSelect;

/**
 * Separa las filas reintentables de forma segura (fallos claros + las que no se llegaron
 * a enviar) de las dudosas (interrumpidas o con timeout, que quizá sí salieron).
 */
export function splitRetryRows(rows: RecipientRow[]): { safe: RecipientRow[]; doubtful: RecipientRow[] } {
  const safe: RecipientRow[] = [];
  const doubtful: RecipientRow[] = [];
  for (const r of rows) {
    if (r.status === "skipped") safe.push(r);
    else if (r.status === "failed") {
      if (r.error === OPTED_OUT_ERROR) continue; // se dio de baja: no se reintenta
      if (isDoubtfulError(r.error)) doubtful.push(r);
      else safe.push(r);
    }
  }
  return { safe, doubtful };
}

/** Conteos de reintento para la vista de detalle. */
export async function retryBreakdown(db: DB, campaignId: string) {
  const rows = await db
    .select()
    .from(campaignRecipients)
    .where(
      and(
        eq(campaignRecipients.campaignId, campaignId),
        sql`${campaignRecipients.status} in ('failed','skipped')`,
      ),
    );
  const { safe, doubtful } = splitRetryRows(rows);
  return {
    retryable: safe.length,
    doubtful: doubtful.length,
    skipped: rows.filter((r) => r.status === "skipped").length,
  };
}
