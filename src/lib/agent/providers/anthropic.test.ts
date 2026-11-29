import { describe, expect, it, vi } from "vitest";
import { makeAnthropicProvider } from "./anthropic";

describe("anthropic provider", () => {
  it("mapea tool_use y usage del response de Anthropic", async () => {
    const create = vi.fn().mockResolvedValue({
      content: [
        { type: "tool_use", id: "tu1", name: "calcular_total", input: { items: [] } },
      ],
      usage: { input_tokens: 20, output_tokens: 9 },
    });
    const provider = makeAnthropicProvider({ messages: { create } } as never);

    const res = await provider.chat({
      system: "s",
      messages: [{ role: "user", content: "hola" }],
      tools: [{ name: "calcular_total", description: "d", parameters: { type: "object" } }],
      temperature: 0,
      model: "claude-haiku-4-5-20251001",
    });

    expect(res.toolCalls).toEqual([
      { id: "tu1", name: "calcular_total", argsJson: JSON.stringify({ items: [] }) },
    ]);
    expect(res.usage).toEqual({ promptTokens: 20, completionTokens: 9 });
  });

  it("no manda temperature: los Claude actuales la rechazan con 400", async () => {
    const create = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } });
    const provider = makeAnthropicProvider({ messages: { create } } as never);
    await provider.chat({ system: "s", messages: [{ role: "user", content: "hola" }], tools: [], temperature: 0.5, model: "claude-haiku-5-5" });
    const body = create.mock.calls[0][0];
    expect(body).not.toHaveProperty("temperature");
    // El pensamiento del modelo cuenta dentro de max_tokens: con 1024 se cortaba.
    expect(body.max_tokens).toBeGreaterThanOrEqual(8000);
  });

  it("junta solo los bloques de texto e ignora los de pensamiento", async () => {
    const create = vi.fn().mockResolvedValue({
      content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: "Tengo dos opciones" }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const provider = makeAnthropicProvider({ messages: { create } } as never);
    const res = await provider.chat({ system: "s", messages: [{ role: "user", content: "hola" }], tools: [], temperature: 0, model: "claude-haiku-5-5" });
    expect(res.text).toBe("Tengo dos opciones");
  });
});
