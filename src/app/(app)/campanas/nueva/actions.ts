"use server";

import { and, eq, gt, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { requireOrg } from "@/lib/auth/session";
import { checkSubscriptionGate } from "@/lib/billing/gate";
import { createCampaign } from "@/lib/campaigns/create";
import { getWorker } from "@/lib/campaigns/worker";
import { resolveVarMapping } from "@/lib/campaigns/build-carousel-plan";
import { deleteCampaign } from "@/lib/campaigns/manage";
import { normalizePhone } from "@/lib/contacts/phone";
import { campaignRecipients, campaigns, contactTags, contacts } from "@/lib/db/schema";
import { getOrgSettings } from "@/lib/org/settings";
import { buildStandardParams, missingVarKey } from "@/lib/campaigns/params";
import { activeContactFilter, findOptedOut } from "@/lib/optout/registry";

const inputSchema = z.object({
  name: z.string().min(1),
  templateName: z.string().min(1),
  templateLanguage: z.string(),
  source: z.enum(["tags", "adhoc", "contacts"]),
  tagIds: z.array(z.string()).optional(),
  contactIds: z.array(z.string()).optional(),
  adhocRows: z
    .array(
      z.object({
        phone: z.string(),
        name: z.string().optional().nullable(),
        params: z.record(z.string(), z.string()).default({}),
      }),
    )
    .optional(),
  paramsByContact: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  templateType: z.enum(["standard", "carousel", "flow"]).optional(),
  componentPlanJson: z.string().optional().nullable(),
  varMapping: z
    .record(
      z.string(),
      z.object({ kind: z.enum(["field", "literal"]), value: z.string() }),
    )
    .optional(),
  /** Valor por defecto de cada variable ({"1": "..."}) para todos los destinatarios. */
  defaultParams: z.record(z.string(), z.string()).optional(),
  /** Variables que toman el nombre del contacto (con respaldo en defaultParams). */
  nameVars: z.array(z.string()).optional(),
  /** Variables que la plantilla exige (todas deben tener valor). */
  requiredVarKeys: z.array(z.string()).optional(),
  scheduledAt: z.string().optional().nullable(),
  force: z.boolean().optional(),
  replacesDraftId: z.string().optional(),
});

export type CreateCampaignResult =
  | {
      ok: true;
      campaignId: string;
      scheduled: boolean;
      /** Sin teléfono ni identidad de WhatsApp. */
      descartados: number;
      /** Filas del Excel con número inválido. */
      invalidPhones: number;
      /** Filas repetidas (mismo número). */
      duplicados: number;
      /** Destinatarios sin valor para alguna variable. */
      sinValor: number;
      /** Dados de baja. */
      bajas: number;
    }
  | { ok: false; error: string; duplicate?: boolean };

/** Quita el "+" y normaliza para comparar (E.164 cuando se puede). */
function canon(p: string, country: string): string {
  return normalizePhone(p, country) ?? p;
}

/**
 * Anti-footgun: si en los últimos 10 min ya salió una campaña con la misma plantilla
 * y ≥50% de los mismos números, casi seguro es un doble click / reenvío accidental.
 */
async function findRecentDuplicate(
  orgId: string,
  templateName: string,
  phones: string[], // teléfonos o, si no hay, BSUID del destinatario
  country: string,
): Promise<{ name: string; overlap: number } | null> {
  if (phones.length === 0) return null;
  const since = new Date(Date.now() - 10 * 60_000);
  const recent = await db
    .select({ id: campaigns.id, name: campaigns.name })
    .from(campaigns)
    .where(and(eq(campaigns.orgId, orgId), eq(campaigns.templateName, templateName), gt(campaigns.createdAt, since)));
  if (recent.length === 0) return null;

  const newSet = new Set(phones.map((p) => canon(p, country)));
  for (const camp of recent) {
    const rows = await db
      .select({ phone: campaignRecipients.phone, bsuid: campaignRecipients.bsuid })
      .from(campaignRecipients)
      .where(eq(campaignRecipients.campaignId, camp.id));
    const overlap = rows.filter((r) => {
      const id = r.phone ? canon(r.phone, country) : r.bsuid;
      return id && newSet.has(id);
    }).length;
    if (overlap / newSet.size >= 0.5) return { name: camp.name, overlap };
  }
  return null;
}

type Data = z.infer<typeof inputSchema>;
type RecipientsOf = Parameters<typeof createCampaign>[1]["recipients"];
type Resolved =
  | {
      ok: true;
      recipients: RecipientsOf;
      invalidPhones: number;
      duplicados: number;
      sinValor: number;
      sinIdentidad: number;
    }
  | { ok: false; error: string };

function chunks<T>(a: T[], n = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

async function resolveRecipients(orgId: string, data: Data, country: string): Promise<Resolved> {
  const standard = (data.templateType ?? "standard") === "standard";
  const required = standard ? (data.requiredVarKeys ?? []) : [];
  let invalidPhones = 0;
  let duplicados = 0;
  let sinValor = 0;

  const paramsFor = (
    fields: { name: string | null; phone: string; email: string },
    contactId?: string,
    rowParams?: Record<string, string>,
  ): Record<string, string> => {
    if (data.templateType === "carousel" && data.varMapping) {
      return resolveVarMapping(data.varMapping, {
        name: fields.name ?? "",
        phone: fields.phone,
        email: fields.email,
      });
    }
    if (!standard) return {};
    const fromContact = contactId ? data.paramsByContact?.[contactId] : undefined;
    return buildStandardParams(data, fields.name, { ...(fromContact ?? {}), ...(rowParams ?? {}) });
  };

  // Para tags/contacts las variables no pueden venir de un Excel: si falta el valor
  // por defecto y la variable no toma el nombre, se avisa antes de crear nada.
  if (standard && data.source !== "adhoc") {
    for (const k of required) {
      const def = data.defaultParams?.[k]?.trim();
      const porNombre = (data.nameVars ?? []).includes(k);
      const porContacto = Object.values(data.paramsByContact ?? {}).length > 0;
      if (!def && !porNombre && !porContacto) return { ok: false, error: `Falta el valor de {{${k}}}` };
    }
  }

  let recipients: RecipientsOf = [];

  if (data.source === "tags" || data.source === "contacts") {
    let ids: string[];
    if (data.source === "tags") {
      const tagIds = data.tagIds ?? [];
      if (tagIds.length === 0) return { ok: false, error: "Selecciona al menos un tag" };
      const found: string[] = [];
      for (const part of chunks(tagIds)) {
        const r = await db.select({ id: contactTags.contactId }).from(contactTags).where(inArray(contactTags.tagId, part));
        found.push(...r.map((x) => x.id));
      }
      ids = [...new Set(found)];
      if (ids.length === 0) return { ok: false, error: "Los tags seleccionados no tienen contactos" };
    } else {
      ids = [...new Set(data.contactIds ?? [])];
      if (ids.length === 0) return { ok: false, error: "Selecciona al menos un contacto" };
    }

    const rows: (typeof contacts.$inferSelect)[] = [];
    for (const part of chunks(ids)) {
      rows.push(
        ...(await db
          .select()
          .from(contacts)
          .where(and(eq(contacts.orgId, orgId), inArray(contacts.id, part), activeContactFilter(orgId)))),
      );
    }
    if (rows.length === 0) {
      return {
        ok: false,
        error:
          data.source === "tags"
            ? "Los tags seleccionados no tienen contactos activos"
            : "Los contactos seleccionados no están disponibles",
      };
    }

    for (const c of rows) {
      const params = paramsFor({ name: c.name, phone: c.phone ?? "", email: c.email ?? "" }, c.id);
      if (standard && missingVarKey(params, required)) {
        sinValor++;
        continue;
      }
      recipients.push({ contactId: c.id, phone: c.phone, bsuid: c.bsuid, name: c.name, params });
    }
  } else {
    const adhoc = data.adhocRows ?? [];
    if (adhoc.length === 0) return { ok: false, error: "No hay destinatarios" };
    const seen = new Set<string>();
    for (const r of adhoc) {
      // Normaliza a E.164 con el país de la org: así el opt-out y la deduplicación
      // comparan siempre el mismo formato.
      const phone = normalizePhone(r.phone ?? "", country);
      if (!phone) {
        invalidPhones++;
        continue;
      }
      if (seen.has(phone)) {
        duplicados++;
        continue;
      }
      seen.add(phone);
      const params = paramsFor({ name: r.name ?? null, phone, email: "" }, undefined, r.params);
      if (standard && missingVarKey(params, required)) {
        sinValor++;
        continue;
      }
      recipients.push({ phone, name: r.name ?? null, params });
    }
  }

  if (recipients.length === 0) {
    if (sinValor > 0 && required.length > 0) {
      const k = required.find((key) => !data.defaultParams?.[key]?.trim()) ?? required[0];
      return { ok: false, error: `Falta el valor de {{${k}}}` };
    }
    if (invalidPhones > 0) {
      return { ok: false, error: `${invalidPhones} filas descartadas por número inválido: no quedó ningún destinatario.` };
    }
    return { ok: false, error: "No hay destinatarios válidos" };
  }

  // Un contacto sin teléfono NI BSUID no es alcanzable: se descarta al armar la
  // lista, no al enviar.
  const alcanzables = recipients.filter((r) => r.phone || r.bsuid);
  const sinIdentidad = recipients.length - alcanzables.length;
  recipients = alcanzables;
  if (recipients.length === 0) {
    return { ok: false, error: "Ninguno de los destinatarios tiene teléfono ni identidad de WhatsApp." };
  }
  return { ok: true, recipients, invalidPhones, duplicados, sinValor, sinIdentidad };
}

export type AudiencePreview =
  | { ok: true; willSend: number; excluded: number }
  | { ok: false; error: string };

/**
 * Simulacro para el diálogo de confirmación: cuántos recibirán el mensaje y cuántos
 * quedan fuera (baja, sin teléfono, número inválido, sin valor de variable).
 */
export async function previewAudienceAction(input: unknown): Promise<AudiencePreview> {
  const { orgId } = await requireOrg();
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input inválido" };
  const settings = await getOrgSettings(db, orgId);
  const r = await resolveRecipients(orgId, parsed.data, settings.defaultCountry);
  if (!r.ok) return r;
  const bajas = await findOptedOut(db, orgId, {
    phones: r.recipients.map((x) => x.phone).filter((p): p is string => !!p),
    bsuids: r.recipients.map((x) => x.bsuid).filter((b): b is string => !!b),
  });
  const bajaCount = r.recipients.filter(
    (x) => (x.phone && bajas.phones.has(x.phone)) || (x.bsuid && bajas.bsuids.has(x.bsuid)),
  ).length;
  const bruto =
    parsed.data.source === "adhoc"
      ? (parsed.data.adhocRows ?? []).length
      : r.recipients.length + r.sinValor;
  const willSend = r.recipients.length - bajaCount;
  return { ok: true, willSend, excluded: Math.max(0, bruto - willSend) };
}

export async function createCampaignAction(input: unknown): Promise<CreateCampaignResult> {
  const { orgId, session } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Input inválido" };
  const data = parsed.data;

  const scheduledAt = data.scheduledAt ? new Date(data.scheduledAt) : null;
  if (scheduledAt && Number.isNaN(scheduledAt.getTime())) {
    return { ok: false, error: "La fecha programada no es válida" };
  }
  if (scheduledAt && scheduledAt.getTime() < Date.now() - 60_000) {
    return { ok: false, error: "La fecha programada debe ser a futuro" };
  }

  const settings = await getOrgSettings(db, orgId);
  const resolved = await resolveRecipients(orgId, data, settings.defaultCountry);
  if (!resolved.ok) return resolved;
  const { recipients } = resolved;

  if (!data.force) {
    const dup = await findRecentDuplicate(
      orgId,
      data.templateName,
      recipients.map((r) => r.phone ?? r.bsuid).filter((p): p is string => !!p),
      settings.defaultCountry,
    );
    if (dup) {
      return {
        ok: false,
        duplicate: true,
        error: `Hace menos de 10 minutos enviaste "${dup.name}" con esta misma plantilla a ${dup.overlap} de estos números. ¿Enviar de todas formas?`,
      };
    }
  }

  const { campaignId, total, optedOut } = await createCampaign(db, {
    orgId,
    createdBy: session.user.id,
    name: data.name,
    templateName: data.templateName,
    templateLanguage: data.templateLanguage,
    headerType: "NONE",
    templateType: data.templateType ?? "standard",
    componentPlanJson: data.componentPlanJson ?? null,
    source: data.source === "tags" ? "segment" : "adhoc",
    scheduledAt,
    recipients,
  });

  if (total === 0) {
    // Todos estaban dados de baja: no se deja una campaña vacía.
    await deleteCampaign(db, orgId, campaignId);
    return { ok: false, error: "Todos los destinatarios están dados de baja." };
  }

  if (!scheduledAt) {
    void getWorker(db)
      .runCampaign(campaignId)
      .catch((e) => console.error("sender error", e));
  }

  if (data.replacesDraftId) {
    await deleteCampaign(db, orgId, data.replacesDraftId); // guard de org dentro
  }

  return {
    ok: true,
    campaignId,
    scheduled: Boolean(scheduledAt),
    descartados: resolved.sinIdentidad,
    invalidPhones: resolved.invalidPhones,
    duplicados: resolved.duplicados,
    sinValor: resolved.sinValor,
    bajas: optedOut,
  };
}
