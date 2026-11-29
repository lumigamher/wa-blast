"use server";

import { and, eq, gt, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db/client";
import { requireOrg, requireOrgAdmin } from "@/lib/auth/session";
import { checkSubscriptionGate } from "@/lib/billing/gate";
import { createCampaign } from "@/lib/campaigns/create";
import { failedRowsToRecipients, splitRetryRows } from "@/lib/campaigns/retry";
import { getWorker } from "@/lib/campaigns/worker";
import { campaignRecipients, campaigns } from "@/lib/db/schema";
import { cancelCampaign, deleteCampaign, rescheduleCampaign, type ManageResult } from "@/lib/campaigns/manage";

export type RetryFailedResult =
  | { ok: true; campaignId: string; total: number }
  | { ok: false; error: string };

/**
 * Crea una campaña nueva con los destinatarios fallidos de la original y los que no
 * llegaron a enviarse (detenida). Las filas "dudosas" (interrumpidas o con timeout, que
 * pudieron salir) quedan fuera salvo que el usuario las incluya a propósito.
 */
export async function retryFailedAction(
  campaignId: string,
  opts: { includeDoubtful?: boolean } = {},
): Promise<RetryFailedResult> {
  const { orgId, session } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const [camp] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!camp || camp.orgId !== orgId) return { ok: false, error: "Campaña no encontrada" };
  if (camp.status !== "done" && camp.status !== "failed" && camp.status !== "cancelled") {
    return { ok: false, error: "Espera a que la campaña termine para reintentar" };
  }

  // Doble clic: si ya se creó el reintento hace un momento, no se crea otro.
  const retryName = `${camp.name} (reintento)`;
  const [dup] = await db
    .select({ id: campaigns.id, total: campaigns.total })
    .from(campaigns)
    .where(and(eq(campaigns.orgId, orgId), eq(campaigns.name, retryName), gt(campaigns.createdAt, new Date(Date.now() - 2 * 60_000))));
  if (dup) return { ok: true, campaignId: dup.id, total: dup.total };

  const rows = await db
    .select()
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.campaignId, campaignId), inArray(campaignRecipients.status, ["failed", "skipped"])));
  const { safe, doubtful } = splitRetryRows(rows);
  const toRetry = opts.includeDoubtful ? [...safe, ...doubtful] : safe;
  if (toRetry.length === 0) {
    return {
      ok: false,
      error:
        doubtful.length > 0
          ? `Solo quedan ${doubtful.length} dudosas (pudieron salir). Revísalas antes de reintentar.`
          : "No hay destinatarios para reintentar",
    };
  }

  const { campaignId: newId, total } = await createCampaign(db, {
    orgId,
    createdBy: session.user.id,
    name: retryName,
    templateName: camp.templateName,
    templateLanguage: camp.templateLanguage,
    headerType: camp.headerType as "NONE" | "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT",
    headerHandle: camp.headerHandle,
    templateType: (camp.templateType as "standard" | "carousel") ?? "standard",
    componentPlanJson: camp.componentPlanJson,
    source: "adhoc",
    recipients: failedRowsToRecipients(toRetry),
  });
  if (total === 0) {
    await deleteCampaign(db, orgId, newId);
    return { ok: false, error: "Todos los destinatarios están dados de baja." };
  }

  void getWorker(db)
    .runCampaign(newId)
    .catch((e) => console.error("retry sender error", e));

  return { ok: true, campaignId: newId, total };
}

export async function cancelCampaignAction(id: string): Promise<ManageResult> {
  const { orgId } = await requireOrg();
  const r = await cancelCampaign(db, orgId, id);
  if (r.ok) revalidatePath("/campanas");
  return r;
}

export async function deleteCampaignAction(id: string): Promise<ManageResult> {
  const admin = await requireOrgAdmin();
  if (!admin.ok) return { ok: false, error: admin.error };
  const r = await deleteCampaign(db, admin.orgId, id);
  if (r.ok) revalidatePath("/campanas");
  return r;
}

export async function rescheduleCampaignAction(id: string, scheduledAtIso: string): Promise<ManageResult> {
  const { orgId } = await requireOrg();
  const r = await rescheduleCampaign(db, orgId, id, scheduledAtIso);
  if (r.ok) revalidatePath("/campanas");
  return r;
}
