import type { LlmMessage, LlmProvider } from "./providers/types";
import type { AgentTool, ToolContext, ToolResult } from "./tools/types";

export type AgentStep = {
  tool: string;
  args: unknown;
  result: unknown;
};

export type AgentTurnResult = {
  reply: string | null;
  status: "ok" | "capped" | "escalated" | "error";
  steps: AgentStep[];
  usage: { promptTokens: number; completionTokens: number };
};

export async function runAgentLoop(input: {
  provider: LlmProvider;
  model: string;
  temperature: number;
  system: string;
  history: LlmMessage[];
  tools: AgentTool[];
  maxSteps: number;
  ctx: ToolContext;
}): Promise<AgentTurnResult> {
  const { provider, model, temperature, system, tools, maxSteps, ctx } = input;
  const messages: LlmMessage[] = [...input.history];
  const toolSchemas = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.jsonSchema,
  }));
  const byName = new Map(tools.map((t) => [t.name, t]));
  const steps: AgentStep[] = [];
  const usage = { promptTokens: 0, completionTokens: 0 };
  // Texto que el modelo escribió junto a una llamada a herramienta. Claude suele
  // escribir la respuesta y, en el mismo paso, guardar datos (recopilar_datos);
  // después del resultado termina sin texto porque ya respondió. Sin esto esa
  // respuesta se perdía y el turno contaba como "respondió vacío".
  let textoPendiente: string | null = null;

  for (let i = 0; i < maxSteps; i++) {
    const res = await provider.chat({
      system,
      messages,
      tools: toolSchemas,
      temperature,
      model,
    });
    usage.promptTokens += res.usage.promptTokens;
    usage.completionTokens += res.usage.completionTokens;

    if (res.toolCalls.length === 0) {
      const final = res.text && res.text.trim() ? res.text : null;
      if (final) return { reply: final, status: "ok", steps, usage };
      // Sin texto propio: vale lo que escribió antes junto a la herramienta.
      if (textoPendiente) return { reply: textoPendiente, status: "ok", steps, usage };
      // Vacío de verdad: un modelo de respaldo puede salvar el turno.
      if (provider.chatRespaldo) {
        const r2 = await provider.chatRespaldo({ system, messages, tools: [], temperature, model });
        usage.promptTokens += r2.usage.promptTokens;
        usage.completionTokens += r2.usage.completionTokens;
        if (r2.text && r2.text.trim()) return { reply: r2.text, status: "ok", steps, usage };
      }
      // Texto vacío = sin respuesta (null): turn.ts decide si es un fallo.
      return { reply: null, status: "ok", steps, usage };
    }

    if (res.text && res.text.trim()) textoPendiente = res.text;
    messages.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });

    for (const call of res.toolCalls) {
      const pushErr = (error: string) =>
        messages.push({
          role: "tool",
          toolCallId: call.id,
          content: JSON.stringify({ ok: false, error }),
        });

      const tool = byName.get(call.name);
      if (!tool) {
        pushErr("tool desconocida");
        continue;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(call.argsJson);
      } catch {
        pushErr("args no son JSON");
        continue;
      }
      const parsed = tool.paramsSchema.safeParse(raw);
      if (!parsed.success) {
        pushErr("args inválidos");
        continue;
      }
      let result: ToolResult;
      try {
        result = await tool.run(parsed.data, ctx);
      } catch (e) {
        result = {
          ok: false,
          error: e instanceof Error ? e.message : "error en la herramienta",
        };
      }
      steps.push({ tool: call.name, args: parsed.data, result });
      if (tool.escalates && result.ok) {
        return { reply: null, status: "escalated", steps, usage };
      }
      messages.push({ role: "tool", toolCallId: call.id, content: JSON.stringify(result) });
    }
  }

  return { reply: null, status: "capped", steps, usage };
}
