import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { organization } from "@/lib/db/schema";
import { getGatewayConfig, saveGatewayConfig } from "./config";

describe("gateway config", () => {
  it("guarda y descifra ambas keys + provider/model", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "anthropic",
      chatModel: "claude-haiku-4-5-20251001",
      openaiKey: "sk-openai",
      anthropicKey: "sk-anthropic",
    });
    const cfg = await getGatewayConfig(db, "o1");
    expect(cfg).toMatchObject({
      chatProvider: "anthropic",
      chatModel: "claude-haiku-4-5-20251001",
      openaiKey: "sk-openai",
      anthropicKey: "sk-anthropic",
    });
  });
  it("conserva la key existente si el patch la trae vacía/ausente", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", { openaiKey: "sk-keep" });
    await saveGatewayConfig(db, "o1", { chatModel: "gpt-5-mini", openaiKey: "" });
    const cfg = await getGatewayConfig(db, "o1");
    expect(cfg?.openaiKey).toBe("sk-keep");
    expect(cfg?.chatModel).toBe("gpt-5-mini");
  });
  it("getGatewayConfig devuelve null si no hay fila", async () => {
    const { db } = makeTestDb();
    expect(await getGatewayConfig(db, "nope")).toBeNull();
  });
  it("guarda y descifra la key de OpenRouter con su provider/modelo", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "openrouter",
      chatModel: "nvidia/nemotron-3.5-lightning:free",
      openrouterKey: "sk-or-v1-abc",
    });
    const cfg = await getGatewayConfig(db, "o1");
    expect(cfg).toMatchObject({
      chatProvider: "openrouter",
      chatModel: "nvidia/nemotron-3.5-lightning:free",
      openrouterKey: "sk-or-v1-abc",
    });
  });
  it("guarda el modelo de respaldo y lo limpia con cadena vacía", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", {
      chatProvider: "openrouter",
      chatModel: "nvidia/nemotron-3.5-lightning:free",
      fallbackModel: "nvidia/nemotron-3.5-lightning",
    });
    expect((await getGatewayConfig(db, "o1"))?.fallbackModel).toBe("nvidia/nemotron-3.5-lightning");
    await saveGatewayConfig(db, "o1", { fallbackModel: "" });
    expect((await getGatewayConfig(db, "o1"))?.fallbackModel).toBeNull();
  });
  it("conserva la key de OpenRouter si el patch la trae vacía", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", { openrouterKey: "sk-or-keep" });
    await saveGatewayConfig(db, "o1", { chatProvider: "openrouter", chatModel: "nvidia/nemotron-3.5-lightning", openrouterKey: "" });
    expect((await getGatewayConfig(db, "o1"))?.openrouterKey).toBe("sk-or-keep");
  });

  it("no deja guardar un modelo de otro proveedor, pero guardar solo una llave sí funciona", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await saveGatewayConfig(db, "o1", { chatProvider: "openrouter", chatModel: "nvidia/nemotron-3.5-super-vl:free", openrouterKey: "sk-or" });
    // Cambiar solo el proveedor deja el modelo de OpenRouter con Anthropic: se rechaza.
    await expect(saveGatewayConfig(db, "o1", { chatProvider: "anthropic" })).rejects.toThrow(/no es de Anthropic/);
    await expect(
      saveGatewayConfig(db, "o1", { chatProvider: "anthropic", chatModel: "claude-sonnet-4-6", fallbackModel: "nvidia/x:free" }),
    ).rejects.toThrow(/respaldo/);
    // La llave sola se guarda sin tocar proveedor ni modelo.
    await saveGatewayConfig(db, "o1", { anthropicKey: "sk-ant" });
    expect(await getGatewayConfig(db, "o1")).toMatchObject({ chatProvider: "openrouter", anthropicKey: "sk-ant" });
    await saveGatewayConfig(db, "o1", { chatProvider: "anthropic", chatModel: "claude-sonnet-4-6", fallbackModel: "" });
    expect(await getGatewayConfig(db, "o1")).toMatchObject({ chatProvider: "anthropic", chatModel: "claude-sonnet-4-6", fallbackModel: null });
  });

  it("customBaseUrl: rechaza http, IPs privadas y metadata; deja guardar una https pública", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    for (const customBaseUrl of ["http://api.ejemplo.com/v1", "https://169.254.169.254/v1", "https://127.0.0.1:8080/v1", "https://[::1]/v1"]) {
      await expect(saveGatewayConfig(db, "o1", { customBaseUrl })).rejects.toThrow();
    }
    expect(await getGatewayConfig(db, "o1")).toBeNull();
    await saveGatewayConfig(db, "o1", { customBaseUrl: "https://8.8.8.8/v1" });
    expect((await getGatewayConfig(db, "o1"))?.customBaseUrl).toBe("https://8.8.8.8/v1");
  });
});
