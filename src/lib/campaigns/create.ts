import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { campaignRecipients, campaigns, contacts } from "@/lib/db/schema";
import { findOptedOut } from "@/lib/optout/registry";

export type CreateCampaignInput = {
  orgId: string;
  createdBy: string;
  name: string;
  templateName: string;
  templateLanguage: string;
  headerType: "NONE" | "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT";
  headerHandle?: string | null;
  templateType?: "standard" | "carousel" | "flow";
  componentPlanJson?: string | null;
  source: "segment" | "adhoc";
  segmentId?: string | null;
  scheduledAt?: Date | null;
  recipients: { contactId?: string; phone: string | null; bsuid?: string | null; name?: string | null; params: Record<string, string> }[];
};

export async function createCampaign(
  db: DB,
  input: CreateCampaignInput,
): Promise<{ campaignId: string; total: number; optedOut: number }> {
  const campaignId = `camp_${crypto.randomUUID()}`;
  const now = new Date();

  const contactIds = input.recipients.map((r) => r.contactId).filter(Boolean) as string[];
  const optedOut = new Set<string>();
  if (contactIds.length > 0) {
    const rows = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.orgId, input.orgId), inArray(contacts.id, contactIds), isNull(contacts.optOutAt)));
    const validIds = new Set(rows.map((r) => r.id));
    for (const id of contactIds) if (!validIds.has(id)) optedOut.add(id);
  }

  // Bajas por identidad: registro persistente + contacts (también cubre filas adhoc y
  // contactos que ya se borraron).
  const bajas = await findOptedOut(db, input.orgId, {
    phones: input.recipients.map((r) => r.phone).filter((p): p is string => !!p),
    bsuids: input.recipients.map((r) => r.bsuid).filter((b): b is string => !!b),
  });
  const filtered = input.recipients.filter(
    (r) =>
      !(r.contactId && optedOut.has(r.contactId)) &&
      !(r.phone && bajas.phones.has(r.phone)) &&
      !(r.bsuid && bajas.bsuids.has(r.bsuid)),
  );

  db.transaction((tx) => {
    tx.insert(campaigns).values({
      id: campaignId,
      orgId: input.orgId,
      name: input.name,
      templateName: input.templateName,
      templateLanguage: input.templateLanguage,
      headerType: input.headerType,
      headerHandle: input.headerHandle ?? null,
      templateType: input.templateType ?? "standard",
      componentPlanJson: input.componentPlanJson ?? null,
      source: input.source,
      segmentId: input.segmentId ?? null,
      scheduledAt: input.scheduledAt ?? null,
      status: input.scheduledAt ? "draft" : "queued",
      // Una `queued` sin statusChangedAt no debe parecer colgada al cron.
      statusChangedAt: input.scheduledAt ? null : now,
      total: filtered.length,
      createdBy: input.createdBy,
      createdAt: now,
    }).run();
    if (filtered.length > 0) {
      tx.insert(campaignRecipients).values(
        filtered.map((r) => ({
          campaignId,
          contactId: r.contactId ?? null,
          phone: r.phone,
          bsuid: r.bsuid ?? null,
          name: r.name ?? null,
          params: JSON.stringify(r.params),
          status: "pending" as const,
        })),
      ).run();
    }
  });

  return { campaignId, total: filtered.length, optedOut: input.recipients.length - filtered.length };
}
