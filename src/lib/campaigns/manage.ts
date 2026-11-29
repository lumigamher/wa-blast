import { and, eq, inArray } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { campaignRecipients, campaigns } from "@/lib/db/schema";

export type ManageResult = { ok: true } | { ok: false; error: string };

export const STOPPED_BY_USER_ERROR = "Envío detenido por ti: no se envió";

async function loadOwned(db: DB, orgId: string, id: string) {
  const [camp] = await db.select().from(campaigns).where(eq(campaigns.id, id));
  if (!camp || camp.orgId !== orgId) return null;
  return camp;
}

const CANCELLABLE = ["draft", "queued", "sending"] as const;

/**
 * Cancela una campaña programada (draft) o DETIENE una en curso (queued/sending).
 * Las filas que aún no salieron quedan en "skipped" (recipients.status es texto libre;
 * no se inventa un valor de enum). El worker relee el estado cada pocas filas y sale.
 * Lo que ya se envió no se puede deshacer.
 */
export async function cancelCampaign(db: DB, orgId: string, id: string): Promise<ManageResult> {
  const camp = await loadOwned(db, orgId, id);
  if (!camp) return { ok: false, error: "Campaña no encontrada" };
  if (!(CANCELLABLE as readonly string[]).includes(camp.status)) {
    return { ok: false, error: "Esta campaña ya terminó o fue cancelada" };
  }
  const changed = db.transaction((tx) => {
    // La condición de estado se repite en el UPDATE: si el worker la terminó entre la
    // lectura y aquí, no se pisa.
    const rows = tx
      .update(campaigns)
      .set({
        status: "cancelled",
        statusChangedAt: new Date(),
        statusReason: camp.status === "draft" ? null : "Detuviste el envío manualmente.",
      })
      .where(and(eq(campaigns.id, id), eq(campaigns.orgId, orgId), inArray(campaigns.status, [...CANCELLABLE])))
      .returning({ id: campaigns.id })
      .all();
    if (rows.length === 0) return false;
    tx.update(campaignRecipients)
      .set({ status: "skipped", error: STOPPED_BY_USER_ERROR })
      .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.status, "pending")))
      .run();
    return true;
  });
  if (!changed) return { ok: false, error: "La campaña cambió de estado; recarga la página" };
  return { ok: true };
}

const DELETABLE = ["draft", "cancelled", "done", "failed"];

export async function deleteCampaign(db: DB, orgId: string, id: string): Promise<ManageResult> {
  const camp = await loadOwned(db, orgId, id);
  if (!camp) return { ok: false, error: "Campaña no encontrada" };
  if (!DELETABLE.includes(camp.status)) {
    return { ok: false, error: "No se puede eliminar una campaña en curso" };
  }
  const deleted = await db
    .delete(campaigns)
    .where(and(eq(campaigns.id, id), eq(campaigns.orgId, orgId), inArray(campaigns.status, DELETABLE)))
    .returning({ id: campaigns.id });
  if (deleted.length === 0) return { ok: false, error: "La campaña cambió de estado; recarga la página" };
  return { ok: true };
}

export async function rescheduleCampaign(
  db: DB,
  orgId: string,
  id: string,
  scheduledAtIso: string,
): Promise<ManageResult> {
  const camp = await loadOwned(db, orgId, id);
  if (!camp) return { ok: false, error: "Campaña no encontrada" };
  if (camp.status !== "draft") {
    return { ok: false, error: "Solo se pueden reprogramar campañas que aún no han salido" };
  }
  const when = new Date(scheduledAtIso);
  if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() - 60_000) {
    return { ok: false, error: "La fecha programada debe ser a futuro" };
  }
  const changed = await db
    .update(campaigns)
    .set({ scheduledAt: when })
    .where(and(eq(campaigns.id, id), eq(campaigns.orgId, orgId), eq(campaigns.status, "draft")))
    .returning({ id: campaigns.id });
  if (changed.length === 0) return { ok: false, error: "La campaña cambió de estado; recarga la página" };
  return { ok: true };
}
