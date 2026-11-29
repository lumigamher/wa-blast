import { describe, expect, it, vi } from "vitest";
import { makeGoogleProvider, toGeminiContents } from "./google";

describe("google provider", () => {
  it("agrupa las respuestas de llamadas paralelas en un solo content user", () => {
    const contents = toGeminiContents([
      { role: "user", content: "hola" },
      {
        role: "assistant",
        content: null,
        toolCalls: [
          { id: "a__0", name: "a", argsJson: "{}" },
          { id: "b__1", name: "b", argsJson: "{}" },
        ],
      },
      { role: "tool", toolCallId: "a__0", content: '{"ok":true}' },
      { role: "tool", toolCallId: "b__1", content: '{"ok":true}' },
    ]);
    expect(contents).toHaveLength(3);
    expect(contents[2].role).toBe("user");
    expect(contents[2].parts).toHaveLength(2);
  });

  it("no mezcla una respuesta de herramienta con un mensaje de texto del cliente", () => {
    const contents = toGeminiContents([
      { role: "assistant", content: null, toolCalls: [{ id: "a__0", name: "a", argsJson: "{}" }] },
      { role: "tool", toolCallId: "a__0", content: "{}" },
      { role: "user", content: "otra cosa" },
    ]);
    expect(contents).toHaveLength(3);
  });

  it("pide 4096 tokens de salida para que el razonamiento no se coma la respuesta", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "hola" }] } }] }), { status: 200 }));
    await makeGoogleProvider("k", fetchImpl as unknown as typeof fetch).chat({
      system: "s", messages: [{ role: "user", content: "x" }], tools: [], temperature: 0, model: "gemini-2.5-flash",
    });
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body.generationConfig.maxOutputTokens).toBe(4096);
  });
});
