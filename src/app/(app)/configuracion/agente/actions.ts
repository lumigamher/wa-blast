"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { setAgentTool, updateAgentConfig, saveCalendar, saveCatalog, addProduct, deleteProduct, setProductAvailable, setProductsAvailable, saveShipping, updateProductDims } from "@/lib/agent/admin";
import { requireOrg, requireOrgAdmin } from "@/lib/auth/session";
import { checkModuleGate } from "@/lib/billing/access";
import { agentConfigInputSchema } from "@/lib/agent/config-schema";
import { simulateAgentTurn } from "@/lib/agent/simulate";
import { HISTORIAL_MAX, type SimMensaje, type SimRespuesta } from "@/lib/agent/simulate-shared";
import { db } from "@/lib/db/client";
import type { CatalogInput } from "@/lib/agent/admin";
import { getShippingConfig, type ShippingConfig } from "@/lib/agent/integrations/shipping/config";
import { ubicarOrigen } from "@/lib/agent/integrations/shipping/envia";
import { addPaymentMethod, updatePaymentMethod, setPaymentMethodEnabled, deletePaymentMethod, setPaymentMethodQr } from "@/lib/agent/payments/methods";
import type { PaymentType } from "@/lib/agent/payments/methods";
import { addVariant, deleteVariant, setVariantAvailable } from "@/lib/agent/catalog/variants";
import { addImageUrl, deleteImage } from "@/lib/agent/catalog/images";
import { ingestDocument } from "@/lib/agent/rag/ingest";
import { deleteDocument } from "@/lib/agent/rag/admin";
import { resolveEmbeddingProvider } from "@/lib/ai/gateway/resolve";
import { bulkImportProducts, buildProductsTemplate, type ValidProductRow } from "@/lib/agent/catalog/import";

export async function saveAgentConfigAction(
  input: unknown,
): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const parsed = agentConfigInputSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  try {
    await updateAgentConfig(db, r.orgId, parsed.data);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function setAgentToolAction(
  key: string,
  enabled: boolean,
): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    await setAgentTool(db, orgId, key, enabled);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function saveCalendarAction(input: {
  provider: "calcom" | "calendly" | "google";
  apiKey: string;
  eventTypeId: number;
  durationMin: number;
  timezone: string;
}): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    await saveCalendar(db, orgId, input);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function saveCatalogAction(input: CatalogInput): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    await saveCatalog(db, orgId, input);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function addProductAction(input: {
  name: string;
  priceCop: number;
  description?: string;
  sku?: string;
}): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await addProduct(db, orgId, input);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function deleteProductAction(productId: string): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await deleteProduct(db, orgId, productId);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

const TIPOS_DE_PAGO: PaymentType[] = ["nequi", "daviplata", "bre_b", "transferencia", "link"];

export async function addPaymentMethodAction(input: {
  type: string;
  label: string;
  details: string;
}): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    if (!TIPOS_DE_PAGO.includes(input.type as PaymentType)) {
      return { error: "Tipo de medio de pago inválido" };
    }
    await addPaymentMethod(db, orgId, {
      type: input.type as PaymentType,
      label: input.label,
      details: input.details,
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function updatePaymentMethodAction(
  id: string,
  input: { type: string; label: string; details: string },
): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    if (!TIPOS_DE_PAGO.includes(input.type as PaymentType)) {
      return { error: "Tipo de medio de pago inválido" };
    }
    await updatePaymentMethod(db, orgId, id, {
      type: input.type as PaymentType,
      label: input.label,
      details: input.details,
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function togglePaymentMethodAction(
  id: string,
  enabled: boolean,
): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    await setPaymentMethodEnabled(db, orgId, id, enabled);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function deletePaymentMethodAction(id: string): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    await deletePaymentMethod(db, orgId, id);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function addVariantAction(
  productId: string,
  input: { label: string; priceCop?: number | null; sku?: string | null },
): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await addVariant(db, orgId, productId, input);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function deleteVariantAction(variantId: string): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await deleteVariant(db, orgId, variantId);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function setVariantAvailableAction(
  variantId: string,
  enabled: boolean,
): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await setVariantAvailable(db, orgId, variantId, enabled);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function addImageUrlAction(
  productId: string,
  input: { url: string; label?: string | null; variantId?: string | null },
): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await addImageUrl(db, orgId, productId, input);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function deleteImageAction(imageId: string): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await deleteImage(db, orgId, imageId);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function addTextDocumentAction(input: {
  name: string;
  text: string;
}): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    const embeddings = await resolveEmbeddingProvider(db, orgId);
    if (!embeddings) return { error: "Configura tu API key de OpenAI en Configuración › IA para indexar documentos." };
    await ingestDocument(
      db,
      orgId,
      { name: input.name || "Documento", text: input.text, source: "text" },
      { embeddings },
    );
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function deleteDocumentAction(
  documentId: string,
): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await deleteDocument(db, orgId, documentId);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente");
  return { ok: true };
}

export async function removePaymentQrAction(id: string): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    await setPaymentMethodQr(db, orgId, id, null);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente/pagos");
  return { ok: true };
}

export async function setProductAvailableAction(
  id: string,
  available: boolean,
): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await setProductAvailable(db, orgId, id, available);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente/catalogo");
  return { ok: true };
}

export async function setProductsAvailableAction(
  ids: string[],
  available: boolean,
): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await setProductsAvailable(db, orgId, ids, available);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente/catalogo");
  return { ok: true };
}

export async function importProductsAction(
  rows: ValidProductRow[],
): Promise<{ ok: true; summary: Awaited<ReturnType<typeof bulkImportProducts>> } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    const summary = await bulkImportProducts(db, orgId, rows);
    revalidatePath("/configuracion/agente/catalogo");
    return { ok: true, summary };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
}

export async function downloadProductsTemplateAction(): Promise<{ base64: string } | { error: string }> {
  try {
    const buf = await buildProductsTemplate();
    return { base64: Buffer.from(buf).toString("base64") };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
}

export async function saveShippingAction(input: ShippingConfig): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    const actual = await getShippingConfig(db, orgId);
    // La llave guardada de otro proveedor no sirve para este (y no se le manda).
    if (input.provider !== "manual" && !input.credentials.apiKey && actual?.provider !== input.provider) {
      return { error: `Pega la llave de ${input.provider === "envia" ? "Envia" : "Mipaquete"} para guardar` };
    }
    if (input.provider === "envia") {
      const ciudad = String(input.config.originCityName ?? "");
      const sandbox = input.config.sandbox === true;
      const previo = actual?.provider === "envia" ? actual.config : null;
      // Solo se vuelve a ubicar el origen si cambió: así un Envia lento no impide guardar lo demás.
      const igual =
        previo &&
        previo.originCityName === ciudad &&
        (previo.sandbox === true) === sandbox &&
        typeof previo.originCityCode === "string" &&
        typeof previo.originState === "string";
      const origen = igual
        ? { originCityName: ciudad, originCityCode: previo.originCityCode, originState: previo.originState }
        : await ubicarOrigen(ciudad, { sandbox });
      if ("error" in origen) return { error: origen.error };
      input = { ...input, config: { ...input.config, ...origen } };
    }
    await saveShipping(db, orgId, input);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente/envios");
  return { ok: true };
}

export async function updateProductDimsAction(
  id: string,
  dims: { weightGrams?: number | null; lengthCm?: number | null; widthCm?: number | null; heightCm?: number | null },
): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await updateProductDims(db, orgId, id, dims);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath("/configuracion/agente/catalogo");
  return { ok: true };
}

const historialSimulado = z
  .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().trim().min(1).max(4000) }))
  .min(1)
  .max(HISTORIAL_MAX);

/** Un turno del simulador: el agente responde como en WhatsApp, sin enviar ni guardar nada. */
export async function simulateAgentAction(historial: SimMensaje[]): Promise<SimRespuesta> {
  const { orgId } = await requireOrg();
  if (!(await checkModuleGate(db, orgId, "agente"))) {
    return { ok: false, error: "Tu plan no incluye el agente de IA o la suscripción no está activa." };
  }
  const parsed = historialSimulado.safeParse(historial);
  if (!parsed.success) return { ok: false, error: "La conversación de prueba no es válida" };
  try {
    return await simulateAgentTurn(db, orgId, parsed.data);
  } catch (e) {
    console.error("[simulador del agente]", e);
    return { ok: false, error: "No se pudo correr la prueba. Intenta de nuevo." };
  }
}
