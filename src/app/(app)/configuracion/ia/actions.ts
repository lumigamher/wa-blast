"use server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db/client";
import { requireOrgAdmin } from "@/lib/auth/session";
import { getGatewayConfig, saveGatewayConfig, type GatewayPatch, type GatewayProvider } from "@/lib/ai/gateway/config";
import { listProviderModels, type ListModelsResult } from "@/lib/ai/gateway/list-models";
import { resolveChatProvider, resolveEmbeddingProvider } from "@/lib/ai/gateway/resolve";

export async function saveGatewayAction(patch: GatewayPatch): Promise<{ ok: true } | { error: string }> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { error: r.error };
  const orgId = r.orgId;
  try {
    await saveGatewayConfig(db, orgId, patch);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error al guardar" };
  }
  revalidatePath("/configuracion/ia");
  return { ok: true };
}

/**
 * Lista los modelos disponibles del proveedor usando la key YA guardada de la org
 * (la key nunca viaja de vuelta al navegador).
 */
export async function listModelsAction(provider: GatewayProvider): Promise<ListModelsResult> {
  const r = await requireOrgAdmin();
  if (!r.ok) return { ok: false, error: r.error };
  const orgId = r.orgId;
  const cfg = await getGatewayConfig(db, orgId);
  const key =
    provider === "openai"
      ? cfg?.openaiKey
      : provider === "anthropic"
        ? cfg?.anthropicKey
        : provider === "google"
          ? cfg?.googleKey
          : provider === "openrouter"
            ? cfg?.openrouterKey
            : cfg?.customKey;
  if (!key) return { ok: false, error: "Primero guarda la API key de este proveedor." };
  if (provider === "custom" && !cfg?.customBaseUrl)
    return { ok: false, error: "Primero guarda la URL base de tu proveedor." };
  return listProviderModels(provider, key, cfg?.customBaseUrl);
}

export async function testGatewayAction(
  which: "chat" | "openai-embeddings",
): Promise<{ ok: true; detail: string } | { error: string }> {
  const r0 = await requireOrgAdmin();
  if (!r0.ok) return { error: r0.error };
  const orgId = r0.orgId;
  try {
    if (which === "chat") {
      const r = await resolveChatProvider(db, orgId);
      if (!r.ok) return { error: r.error };
      const res = await r.provider.chat({
        system: "Responde solo 'ok'.",
        messages: [{ role: "user", content: "ok" }],
        tools: [],
        temperature: 0,
        model: r.model,
      });
      return { ok: true, detail: `Modelo ${r.model} respondió (${res.usage.completionTokens} tokens).` };
    }
    const emb = await resolveEmbeddingProvider(db, orgId);
    if (!emb) return { error: "Falta tu API key de OpenAI." };
    const vecs = await emb.embed(["ping"]);
    return { ok: true, detail: `Embeddings OK (dim ${vecs[0]?.length ?? 0}).` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "La prueba falló (¿key inválida?)." };
  }
}
