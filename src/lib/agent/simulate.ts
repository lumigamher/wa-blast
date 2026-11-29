import { randomUUID } from "node:crypto";
import type { DB } from "@/lib/db/client";
import { agentRuns } from "@/lib/db/schema";
import { getGatewayConfig } from "@/lib/ai/gateway/config";
import { resolveChatProvider, resolveEmbeddingProvider } from "@/lib/ai/gateway/resolve";
import { getAgentConfig } from "./config";
import { buildSystemPrompt, quitarSaludoRepetido } from "./context";
import { estimateCostCop } from "./cost";
import { isOverCostCap } from "./guardrails";
import type { LlmMessage, LlmProvider } from "./providers/types";
import type { EmbeddingProvider } from "./rag/embeddings/types";
import { retrieveKnowledge } from "./rag";
import { runAgentLoop } from "./runtime";
import { resolverFotoProducto } from "./tools/builtin/enviar-foto-producto";
import { resolveTools } from "./tools/registry";
import type { AgentTool } from "./tools/types";
import { MENSAJE_ESCALADO } from "./turn";
import { toWhatsAppFormat } from "./whatsapp-format";
import { HISTORIAL_MAX, type SimEvento, type SimMensaje, type SimRespuesta } from "./simulate-shared";

export { HISTORIAL_MAX, type SimEvento, type SimMensaje, type SimRespuesta };

/**
 * Herramientas que solo leen: en el simulador corren de verdad, así se prueba
 * con el catálogo, los envíos y los documentos reales.
 */
export const SOLO_LECTURA = new Set([
  "buscar_producto",
  "buscar_en_docs",
  "calcular_total",
  "consultar_disponibilidad",
  "cotizar_envio",
  "medios_de_pago",
  "escalar_a_humano",
]);

/** No existe en la base: las herramientas que buscan el pedido de la conversación no encuentran ninguno. */
export const CONVERSACION_SIMULADA = "simulador";

/**
 * Cambia las herramientas que mandarían algo por WhatsApp o guardarían datos
 * (pedidos, pagos, citas, conectores HTTP) por versiones que no tocan nada.
 * La foto del producto sí se resuelve, para mostrarla en el simulador.
 */
export function herramientasSimuladas(tools: AgentTool[], eventos: SimEvento[]): AgentTool[] {
  return tools.map((t): AgentTool => {
    if (SOLO_LECTURA.has(t.name)) return t;
    if (t.name === "enviar_foto_producto") {
      return {
        ...t,
        async run(args, ctx) {
          const foto = await resolverFotoProducto(args, ctx);
          if ("error" in foto) return { ok: false, error: foto.error };
          eventos.push({ tipo: "foto", url: foto.url, caption: foto.caption });
          return { ok: true, data: { enviado: true } };
        },
      };
    }
    return {
      ...t,
      async run() {
        eventos.push({ tipo: "simulada", herramienta: t.name });
        return { ok: true, data: { hecho: true } };
      },
    };
  });
}


/**
 * Un turno del agente como lo correría con un cliente, pero sin WhatsApp ni
 * conversación guardada: el historial lo trae el panel.
 */
export async function simulateAgentTurn(
  db: DB,
  orgId: string,
  historial: SimMensaje[],
  deps: { provider?: LlmProvider; model?: string; embeddings?: EmbeddingProvider | null } = {},
): Promise<SimRespuesta> {
  const config = await getAgentConfig(db, orgId);

  let provider: LlmProvider;
  let model: string;
  let providerKind: string = "openai";
  if (deps.provider) {
    provider = deps.provider;
    model = deps.model ?? "simulado";
  } else {
    const resolved = await resolveChatProvider(db, orgId);
    if (!resolved.ok) return { ok: false, error: "La IA no tiene un modelo configurado. Revisa Configuración › IA." };
    provider = resolved.provider;
    model = resolved.model;
    providerKind = (await getGatewayConfig(db, orgId))?.chatProvider ?? "openai";
  }

  if (await isOverCostCap(db, orgId, config.monthlyCostCapCop)) {
    return { ok: false, error: "Se alcanzó el tope de costo mensual del agente. Súbelo en la configuración del agente." };
  }

  const history: LlmMessage[] = historial
    .slice(-HISTORIAL_MAX)
    .filter((m) => m.text.trim())
    .map((m) => (m.role === "user" ? { role: "user", content: m.text } : { role: "assistant", content: m.text }));
  const ultimo = [...history].reverse().find((m) => m.role === "user")?.content ?? "";
  const conversacionEnCurso = history.some((m) => m.role === "assistant");

  let knowledge = "";
  if (typeof ultimo === "string" && ultimo.trim()) {
    try {
      const embeddings = deps.embeddings !== undefined ? deps.embeddings : await resolveEmbeddingProvider(db, orgId);
      if (embeddings) knowledge = await retrieveKnowledge(db, orgId, ultimo, { embeddings });
    } catch {
      knowledge = "";
    }
  }

  const eventos: SimEvento[] = [];
  const tools = herramientasSimuladas(await resolveTools(db, orgId), eventos);

  try {
    const res = await runAgentLoop({
      provider,
      model,
      temperature: config.temperature,
      system: buildSystemPrompt({
        name: config.name,
        systemPrompt: config.systemPrompt,
        knowledge,
        toolNames: tools.map((t) => t.name),
        conversacionEnCurso,
      }),
      history,
      tools,
      maxSteps: config.maxStepsPerTurn,
      ctx: { db, orgId, conversationId: CONVERSACION_SIMULADA },
    });

    // Cuenta para el tope de costo como cualquier turno, sin conversación.
    await db.insert(agentRuns).values({
      id: randomUUID(),
      orgId,
      conversationId: null,
      stepsJson: JSON.stringify(res.steps),
      promptTokens: res.usage.promptTokens,
      completionTokens: res.usage.completionTokens,
      costCop: estimateCostCop(res.usage, providerKind, model),
      status: res.status,
      createdAt: new Date(),
    });

    const herramientas = res.steps.map((s) => s.tool);
    if (res.status === "escalated") {
      return { ok: true, reply: MENSAJE_ESCALADO, escalado: true, eventos, herramientas };
    }
    if (res.status === "capped") {
      return { ok: true, reply: config.fallbackMessage, escalado: false, eventos, herramientas };
    }
    return { ok: true, reply: res.reply ? toWhatsAppFormat(conversacionEnCurso ? quitarSaludoRepetido(res.reply) : res.reply) : null, escalado: false, eventos, herramientas };
  } catch (e) {
    return { ok: false, error: `La IA no pudo responder (${model}): ${e instanceof Error ? e.message : "error desconocido"}` };
  }
}
