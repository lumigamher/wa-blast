import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { DB } from "@/lib/db/client";
import { makeAnthropicProvider } from "@/lib/agent/providers/anthropic";
import { makeGoogleProvider } from "@/lib/agent/providers/google";
import { makeOpenAiProvider } from "@/lib/agent/providers/openai";
import type { LlmProvider } from "@/lib/agent/providers/types";
import { makeOpenAiEmbeddingProvider } from "@/lib/agent/rag/embeddings/openai";
import type { EmbeddingProvider } from "@/lib/agent/rag/embeddings/types";
import { assertPublicUrl } from "@/lib/security/assert-public-url";
import { type GatewayConfig, type GatewayProvider, getGatewayConfig } from "./config";
import { errorRespaldo } from "./model-provider";
import { withFallbackModel, withFallbackProvider } from "./with-fallback";

export type ChatResolution =
  | { ok: true; provider: LlmProvider; model: string; fallbackModel: string | null }
  | { ok: false; error: string };

/** Tiempo máximo por llamada al modelo y reintentos propios del SDK. */
export const LLM_TIMEOUT_MS = 60_000;
export const LLM_MAX_RETRIES = 1;

const sinRedirecciones = ((input: RequestInfo | URL, init?: RequestInit) =>
  fetch(input, { ...init, redirect: "error" })) as typeof fetch;

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * OpenRouter expone la API de chat completions de OpenAI tal cual, así que
 * reusamos el mismo adaptador. Los headers de atribución son opcionales pero
 * OpenRouter los usa para el ranking público de apps.
 */
export function makeOpenRouterClient(apiKey: string): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL: OPENROUTER_BASE_URL,
    timeout: LLM_TIMEOUT_MS,
    maxRetries: LLM_MAX_RETRIES,
    defaultHeaders: {
      "HTTP-Referer": "https://luladev.com",
      "X-Title": "Lula",
    },
  });
}

type Base = { ok: true; provider: LlmProvider } | { ok: false; error: string };

/** Cliente del proveedor indicado con las llaves de la org, sin respaldo. */
async function proveedorBase(kind: GatewayProvider, cfg: GatewayConfig): Promise<Base> {
  if (kind === "anthropic") {
    if (!cfg.anthropicKey) return { ok: false, error: "Falta tu API key de Anthropic. Agrégala en Configuración › IA." };
    return {
      ok: true,
      provider: makeAnthropicProvider(new Anthropic({ apiKey: cfg.anthropicKey, timeout: LLM_TIMEOUT_MS, maxRetries: LLM_MAX_RETRIES })),
    };
  }
  if (kind === "google") {
    if (!cfg.googleKey) return { ok: false, error: "Falta tu API key de Google. Agrégala en Configuración › IA." };
    return { ok: true, provider: makeGoogleProvider(cfg.googleKey) };
  }
  if (kind === "openrouter") {
    if (!cfg.openrouterKey) return { ok: false, error: "Falta tu API key de OpenRouter. Agrégala en Configuración › IA." };
    return { ok: true, provider: makeOpenAiProvider(makeOpenRouterClient(cfg.openrouterKey)) };
  }
  if (kind === "custom") {
    if (!cfg.customKey || !cfg.customBaseUrl)
      return { ok: false, error: "Falta la URL base o la API key de tu proveedor. Agrégalas en Configuración › IA." };
    try {
      await assertPublicUrl(cfg.customBaseUrl);
    } catch (e) {
      return { ok: false, error: `La URL base de tu proveedor no sirve: ${e instanceof Error ? e.message : "no permitida"} Corrígela en Configuración › IA.` };
    }
    return {
      ok: true,
      provider: makeOpenAiProvider(
        new OpenAI({
          apiKey: cfg.customKey,
          baseURL: cfg.customBaseUrl,
          timeout: LLM_TIMEOUT_MS,
          maxRetries: LLM_MAX_RETRIES,
          fetch: sinRedirecciones,
        }),
      ),
    };
  }
  if (!cfg.openaiKey) return { ok: false, error: "Falta tu API key de OpenAI. Agrégala en Configuración › IA." };
  return {
    ok: true,
    provider: makeOpenAiProvider(new OpenAI({ apiKey: cfg.openaiKey, timeout: LLM_TIMEOUT_MS, maxRetries: LLM_MAX_RETRIES })),
  };
}

export async function resolveChatProvider(db: DB, orgId: string): Promise<ChatResolution> {
  const cfg = await getGatewayConfig(db, orgId);
  if (!cfg) return { ok: false, error: "Configura tu modelo y API key en Configuración › IA." };
  // Configuraciones viejas pueden tener un modelo de otro proveedor: mejor avisar que llamar y fallar.
  const cruzado = errorRespaldo(cfg.chatProvider, cfg.chatModel, cfg.fallbackProvider, cfg.fallbackModel, {
    soloClaramenteAjeno: true,
  });
  if (cruzado) return { ok: false, error: `${cruzado} Corrígelo en Configuración › IA.` };

  const principal = await proveedorBase(cfg.chatProvider, cfg);
  if (!principal.ok) return principal;
  const resultado = (provider: LlmProvider): ChatResolution => ({
    ok: true,
    provider,
    model: cfg.chatModel,
    fallbackModel: cfg.fallbackModel,
  });

  const fallbackModel = cfg.fallbackModel?.trim() || null;
  if (!fallbackModel) return resultado(principal.provider);

  const provRespaldo = cfg.fallbackProvider ?? cfg.chatProvider;
  if (provRespaldo === cfg.chatProvider) {
    return resultado(withFallbackModel(principal.provider, fallbackModel));
  }
  const respaldo = await proveedorBase(provRespaldo, cfg);
  if (!respaldo.ok) {
    // Sin llave del respaldo: el principal sigue funcionando solo.
    console.warn(`[ai-gateway] org ${orgId}: respaldo ${provRespaldo} sin configurar (${respaldo.error})`);
    return resultado(principal.provider);
  }
  return resultado(withFallbackProvider(principal.provider, respaldo.provider, fallbackModel, provRespaldo));
}

export async function resolveEmbeddingProvider(db: DB, orgId: string): Promise<EmbeddingProvider | null> {
  const cfg = await getGatewayConfig(db, orgId);
  if (!cfg?.openaiKey) return null;
  return makeOpenAiEmbeddingProvider(new OpenAI({ apiKey: cfg.openaiKey }));
}
