import { describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { aiGateway, organization } from "@/lib/db/schema";
import { saveGatewayConfig } from "./config";
import { makeOpenRouterClient, OPENROUTER_BASE_URL, resolveChatProvider, resolveEmbeddingProvider } from "./resolve";

describe("gateway resolve", () => {
  it("resolveChatProvider arma provider OpenAI con su key", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "openai",
      chatModel: "gpt-5-mini",
      openaiKey: "sk-x",
    });
    const r = await resolveChatProvider(db, "o1");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.model).toBe("gpt-5-mini");
      expect(typeof r.provider.chat).toBe("function");
    }
  });
  it("resolveChatProvider falla legible si falta la key del proveedor elegido", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "anthropic",
      chatModel: "claude-haiku-4-5-20251001",
      openaiKey: "sk-x",
    });
    const r = await resolveChatProvider(db, "o1");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Anthropic/i);
  });
  it("resolveChatProvider falla si no hay config", async () => {
    const { db } = makeTestDb();
    expect((await resolveChatProvider(db, "nope")).ok).toBe(false);
  });
  it("resolveEmbeddingProvider usa la key OpenAI aunque el chat sea Anthropic", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "anthropic",
      chatModel: "claude-haiku-4-5-20251001",
      anthropicKey: "sk-a",
      openaiKey: "sk-o",
    });
    const emb = await resolveEmbeddingProvider(db, "o1");
    expect(emb).not.toBeNull();
    expect(emb?.model).toBe("text-embedding-3-small");
  });
  it("makeOpenRouterClient apunta al endpoint de OpenRouter", () => {
    const client = makeOpenRouterClient("sk-or-1");
    expect(client.baseURL).toBe(OPENROUTER_BASE_URL);
    expect(client.baseURL).toBe("https://openrouter.ai/api/v1");
  });

  it("resolveChatProvider arma provider OpenRouter con su key y modelo", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "openrouter",
      chatModel: "nvidia/nemotron-3.5-lightning:free",
      openrouterKey: "sk-or-1",
    });
    const r = await resolveChatProvider(db, "o1");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.model).toBe("nvidia/nemotron-3.5-lightning:free");
      expect(typeof r.provider.chat).toBe("function");
    }
  });

  it("resolveChatProvider reporta el modelo de respaldo configurado", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "openrouter",
      chatModel: "nvidia/nemotron-3.5-lightning:free",
      openrouterKey: "sk-or-1",
      fallbackModel: "nvidia/nemotron-3.5-lightning",
    });
    const r = await resolveChatProvider(db, "o1");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.fallbackModel).toBe("nvidia/nemotron-3.5-lightning");
  });

  it("resolveChatProvider deja el respaldo en null si no se configuró", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", { chatProvider: "openai", chatModel: "gpt-5-mini", openaiKey: "sk-x" });
    const r = await resolveChatProvider(db, "o1");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.fallbackModel).toBeNull();
  });

  it("resolveChatProvider falla legible si falta la key de OpenRouter", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "openrouter",
      chatModel: "nvidia/nemotron-3.5-lightning:free",
      openaiKey: "sk-x",
    });
    const r = await resolveChatProvider(db, "o1");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/OpenRouter/i);
  });

  it("resolveEmbeddingProvider null sin key OpenAI", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", { chatProvider: "anthropic", chatModel: "claude-haiku-4-5-20251001", anthropicKey: "sk-a" });
    expect(await resolveEmbeddingProvider(db, "o1")).toBeNull();
  });

  it("una config vieja con modelo de otro proveedor no llama a la IA: explica qué corregir", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    // Así quedó guardada antes de la validación: Anthropic con modelos de OpenRouter.
    await db.insert(aiGateway).values({
      orgId: "o1",
      chatProvider: "anthropic",
      chatModel: "nvidia/nemotron-3.5-super-vl:free",
      updatedAt: new Date(),
    });
    const r = await resolveChatProvider(db, "o1");
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/no es de Anthropic.*Configuración › IA/) });
  });
  it("custom: si la base guardada ya no es pública (antes de cada uso) no arma el cliente", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", { chatProvider: "custom", chatModel: "mi-modelo", customKey: "k", customBaseUrl: "https://8.8.8.8/v1" });
    expect((await resolveChatProvider(db, "o1")).ok).toBe(true);
    // Alguien (o un cambio de DNS/BD) deja una base interna: se rechaza al resolver.
    await db.update(aiGateway).set({ customBaseUrl: "https://169.254.169.254/v1" });
    const r = await resolveChatProvider(db, "o1");
    expect(r.ok).toBe(false);
  });

  it("con respaldo en otro proveedor: Claude principal y OpenAI de respaldo", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "anthropic",
      chatModel: "claude-haiku-5-5",
      fallbackProvider: "openai",
      fallbackModel: "gpt-5.6-luna",
      anthropicKey: "sk-ant-x",
      openaiKey: "sk-x",
    });
    const r = await resolveChatProvider(db, "o1");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.model).toBe("claude-haiku-5-5");
      expect(typeof r.provider.chatRespaldo).toBe("function");
    }
  });

  it("respaldo en otro proveedor sin su llave: el principal sigue solo", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "anthropic",
      chatModel: "claude-haiku-5-5",
      fallbackProvider: "openai",
      fallbackModel: "gpt-5.6-luna",
      anthropicKey: "sk-ant-x",
    });
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await resolveChatProvider(db, "o1");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.provider.chatRespaldo).toBeUndefined();
    spy.mockRestore();
  });

  it("al guardar valida el modelo de respaldo contra SU proveedor", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await expect(
      saveGatewayConfig(db, "o1", { chatProvider: "anthropic", chatModel: "claude-haiku-5-5", fallbackProvider: "openai", fallbackModel: "claude-sonnet-5-5" }),
    ).rejects.toThrow("El modelo de respaldo");
    await expect(
      saveGatewayConfig(db, "o1", { chatProvider: "anthropic", chatModel: "claude-haiku-5-5", fallbackProvider: "inventado" as never }),
    ).rejects.toThrow("Proveedor de respaldo no válido");
  });
});

