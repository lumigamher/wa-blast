import { describe, expect, it } from "vitest";
import { errorModeloCruzado, modeloClaramenteAjeno, modeloDelProveedor } from "./model-provider";

describe("modeloDelProveedor", () => {
  it("acepta los modelos de cada proveedor", () => {
    expect(modeloDelProveedor("openai", "gpt-5-mini")).toBe(true);
    expect(modeloDelProveedor("openai", "o4-mini")).toBe(true);
    expect(modeloDelProveedor("anthropic", "claude-haiku-4-5-20251001")).toBe(true);
    expect(modeloDelProveedor("google", "gemini-2.5-flash")).toBe(true);
    expect(modeloDelProveedor("openrouter", "nvidia/nemotron-3.5-super-vl:free")).toBe(true);
    expect(modeloDelProveedor("openrouter", "anthropic/claude-haiku-4.5")).toBe(true);
    expect(modeloDelProveedor("custom", "lo-que-sea")).toBe(true);
  });

  it("rechaza modelos cruzados y vacíos", () => {
    expect(modeloDelProveedor("anthropic", "nvidia/nemotron-3.5-super-vl:free")).toBe(false);
    expect(modeloDelProveedor("anthropic", "gpt-5-mini")).toBe(false);
    expect(modeloDelProveedor("openai", "claude-sonnet-4-6")).toBe(false);
    expect(modeloDelProveedor("google", "gpt-5")).toBe(false);
    expect(modeloDelProveedor("openrouter", "gpt-5-mini")).toBe(false);
    expect(modeloDelProveedor("openai", "  ")).toBe(false);
  });
});

describe("errorModeloCruzado", () => {
  it("explica qué modelo no cuadra, también el de respaldo", () => {
    expect(errorModeloCruzado("anthropic", "claude-sonnet-4-6", null)).toBeNull();
    expect(errorModeloCruzado("anthropic", "nvidia/nemotron-3.5-super-vl:free")).toMatch(/no es de Anthropic/);
    expect(errorModeloCruzado("anthropic", "claude-sonnet-4-6", "nvidia/nemotron-3-ultra-550b-a55b:free")).toMatch(/respaldo.*no es de Anthropic/);
    expect(errorModeloCruzado("anthropic", "claude-sonnet-4-6", "  ")).toBeNull();
  });
});

describe("ids reales", () => {
  it("acepta variantes que devuelven las APIs", () => {
    expect(modeloDelProveedor("openrouter", "openrouter/auto")).toBe(true);
    expect(modeloDelProveedor("openrouter", "perplexity/sonar:online")).toBe(true);
    expect(modeloDelProveedor("openai", "ft:gpt-4o-mini:org::abc123")).toBe(true);
    expect(modeloDelProveedor("openai", "chatgpt-4o-latest")).toBe(true);
    expect(modeloDelProveedor("google", "models/gemini-2.5-flash")).toBe(true);
    expect(modeloDelProveedor("anthropic", "  claude-sonnet-4-6  ")).toBe(true);
  });
});

describe("modeloClaramenteAjeno (al responder)", () => {
  it("frena lo que es de otro proveedor sin duda", () => {
    expect(modeloClaramenteAjeno("anthropic", "nvidia/nemotron-3.5-super-vl:free")).toBe(true);
    expect(modeloClaramenteAjeno("openai", "claude-sonnet-4-6")).toBe(true);
    expect(modeloClaramenteAjeno("google", "gpt-5")).toBe(true);
    expect(modeloClaramenteAjeno("openrouter", "gpt-5-mini")).toBe(true);
  });

  it("deja pasar ids raros pero posibles del mismo proveedor", () => {
    expect(modeloClaramenteAjeno("openai", "codex-mini-latest")).toBe(false);
    expect(modeloClaramenteAjeno("google", "models/gemini-2.5-pro")).toBe(false);
    expect(modeloClaramenteAjeno("google", "learnlm-2.0-flash")).toBe(false);
    expect(modeloClaramenteAjeno("custom", "nvidia/x")).toBe(false);
  });

  it("con la opción de respuesta, el error solo sale si es claramente ajeno", () => {
    expect(errorModeloCruzado("openai", "codex-mini-latest", null, { soloClaramenteAjeno: true })).toBeNull();
    expect(errorModeloCruzado("anthropic", "claude-haiku-4-5", "nvidia/x:free", { soloClaramenteAjeno: true })).toMatch(/respaldo/);
  });
});
