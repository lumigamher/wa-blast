"use server";

import { db } from "@/lib/db/client";
import { requireOrg } from "@/lib/auth/session";
import { checkSubscriptionGate } from "@/lib/billing/gate";
import { getOrgSettings } from "@/lib/org/settings";
import { credsFromSettings, MetaApiError } from "@/lib/meta/graph";
import { createAndPublishFlow, createFlow, getFlowPreview, type FlowCategory } from "@/lib/meta/flows";
import { generateFlowJson } from "@/lib/flow-ai";
import { resolveChatProvider } from "@/lib/ai/gateway/resolve";
import { sendFlow } from "@/lib/meta/client";
import { createCampaign } from "@/lib/campaigns/create";
import { deleteCampaign } from "@/lib/campaigns/manage";
import { getWorker } from "@/lib/campaigns/worker";
import { normalizePhone } from "@/lib/contacts/phone";
import { isOptedOut } from "@/lib/optout/registry";

export type GenerateFlowResult = { ok: true; flowJson: string } | { ok: false; error: string };
export async function generateFlowAction(request: string): Promise<GenerateFlowResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  if (!request.trim()) return { ok: false, error: "Describe el formulario que quieres" };
  try {
    const resolved = await resolveChatProvider(db, orgId);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    return { ok: true, flowJson: await generateFlowJson(request, { provider: resolved.provider, model: resolved.model }) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Error al generar" };
  }
}

export type CreateFlowResult = { ok: true; id: string; status: string } | { ok: false; error: string };
export async function createFlowAction(input: { name: string; category: FlowCategory; flowJson: string }): Promise<CreateFlowResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const settings = await getOrgSettings(db, orgId);
  const creds = credsFromSettings(settings);
  if (!creds) return { ok: false, error: "Configura tus credenciales de Meta primero" };
  if (!input.name.trim()) return { ok: false, error: "Ponle un nombre al Flow" };
  try {
    JSON.parse(input.flowJson);
  } catch {
    return { ok: false, error: "El Flow JSON no es válido" };
  }
  try {
    const res = await createAndPublishFlow(creds, { name: input.name, categories: [input.category], flowJson: input.flowJson });
    return { ok: true, id: res.id, status: res.status };
  } catch (e) {
    if (e instanceof MetaApiError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Error al crear" };
  }
}

export type PreviewFlowResult = { ok: true; flowId: string; previewUrl: string } | { ok: false; error: string };
export async function previewFlowAction(input: { name: string; flowJson: string }): Promise<PreviewFlowResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const settings = await getOrgSettings(db, orgId);
  const creds = credsFromSettings(settings);
  if (!creds) return { ok: false, error: "Configura tus credenciales de Meta primero" };
  try {
    JSON.parse(input.flowJson);
  } catch {
    return { ok: false, error: "El Flow JSON no es válido" };
  }
  try {
    const { id } = await createFlow(creds, { name: input.name || "Borrador preview", categories: ["LEAD_GENERATION"], flowJson: input.flowJson });
    const { previewUrl } = await getFlowPreview(creds, id);
    return { ok: true, flowId: id, previewUrl };
  } catch (e) {
    if (e instanceof MetaApiError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Error al previsualizar" };
  }
}

export type SendFlowResult = { ok: true; wamid: string } | { ok: false; error: string };
export async function sendFlowAction(input: {
  flowId: string;
  flowName: string;
  to: string;
  cta: string;
  bodyText: string;
}): Promise<SendFlowResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const settings = await getOrgSettings(db, orgId);

  const rawTo = input.to.trim();
  if (!rawTo) return { ok: false, error: "Falta el número de destino" };
  const to = normalizePhone(rawTo, settings.defaultCountry);
  if (!to) return { ok: false, error: "El número no es válido. Escríbelo con el indicativo, por ejemplo +57 300 123 4567." };
  if (await isOptedOut(db, orgId, { phone: to })) {
    return { ok: false, error: "Este contacto pidió no recibir más mensajes. No se le puede enviar." };
  }
  if (!input.cta.trim()) return { ok: false, error: "Falta el texto del botón (CTA)" };
  if (!input.bodyText.trim()) return { ok: false, error: "Falta el mensaje" };

  try {
    const result = await sendFlow(settings, {
      to,
      flowId: input.flowId,
      cta: input.cta,
      bodyText: input.bodyText,
    });

    if ("error" in result) {
      const t = result.error.type;
      const msg =
        t === "outside_24h"
          ? "El cliente debe haberte escrito en las últimas 24h"
          : t === "undeliverable"
            ? "Ese número no tiene WhatsApp o no se le puede entregar"
            : t === "timeout"
              ? "Meta no respondió a tiempo; puede que sí se haya enviado, revisa antes de reintentar"
              : result.error.message;
      return { ok: false, error: msg };
    }

    return { ok: true, wamid: result.wamid };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Error al enviar" };
  }
}

export type SendFlowBatchResult =
  | { ok: true; campaignId: string; total: number; invalid: number; duplicates: number; optedOut: number }
  | { ok: false; error: string };
export async function sendFlowBatchAction(input: {
  flowId: string;
  flowName: string;
  cta: string;
  bodyText: string;
  phones: string[];
}): Promise<SendFlowBatchResult> {
  const { orgId, session } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  if (!input.cta.trim()) return { ok: false, error: "Falta el texto del botón (CTA)" };
  if (!input.bodyText.trim()) return { ok: false, error: "Falta el mensaje" };

  const settings = await getOrgSettings(db, orgId);
  // E.164 con el país de la org: el opt-out y la deduplicación comparan el mismo formato.
  const phones: string[] = [];
  const seen = new Set<string>();
  let invalid = 0;
  let duplicates = 0;
  for (const raw of input.phones) {
    const phone = normalizePhone(raw.replace(/[^0-9+]/g, "").trim(), settings.defaultCountry);
    if (!phone) {
      invalid++;
      continue;
    }
    if (seen.has(phone)) {
      duplicates++;
      continue;
    }
    seen.add(phone);
    phones.push(phone);
  }
  if (phones.length === 0) {
    return { ok: false, error: `Agrega al menos un número válido (${invalid} filas descartadas por número inválido).` };
  }

  try {
    const planJson = JSON.stringify({
      kind: "flow",
      flowId: input.flowId,
      cta: input.cta,
      bodyText: input.bodyText,
    });

    const { campaignId, total, optedOut } = await createCampaign(db, {
      orgId,
      createdBy: session.user.id,
      name: input.flowName,
      templateName: input.flowName,
      templateLanguage: "es_CO",
      headerType: "NONE",
      componentPlanJson: planJson,
      source: "adhoc",
      recipients: phones.map((phone) => ({ phone, params: {} })),
    });

    if (total === 0) {
      await deleteCampaign(db, orgId, campaignId);
      return { ok: false, error: "Todos esos contactos están dados de baja." };
    }

    // Kick off the worker (fire-and-forget)
    void getWorker(db)
      .runCampaign(campaignId)
      .catch((e) => console.error("flow sender error", e));

    return { ok: true, campaignId, total, invalid, duplicates, optedOut };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Error al crear la campaña" };
  }
}
