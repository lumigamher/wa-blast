import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { agentConfigs, agentRuns, agentTools, conversations, messages, orders, organization } from "@/lib/db/schema";
import { makeFakeProvider } from "./testing/fake-provider";
import { SOLO_LECTURA, herramientasSimuladas, simulateAgentTurn } from "./simulate";
import { BUILTIN_TOOLS } from "./tools/registry";
import { MENSAJE_ESCALADO } from "./turn";
import * as foto from "./tools/builtin/enviar-foto-producto";

type Db = ReturnType<typeof makeTestDb>["db"];
const uso = { promptTokens: 4, completionTokens: 2 };

async function seed(db: Db, herramientas: string[] = []) {
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  await db.insert(agentConfigs).values({ orgId: "o1", enabled: false, name: "Lula", systemPrompt: "Vende", provider: "openai", model: "m", temperature: 0, fallbackMessage: "ya te atienden", maxStepsPerTurn: 5, advancedMode: false, updatedAt: new Date() });
  for (const key of herramientas) {
    await db.insert(agentTools).values({ id: randomUUID(), orgId: "o1", type: "builtin", key, enabled: true, configJson: "{}", createdAt: new Date() });
  }
}

const llamada = (name: string, args: unknown) => ({ id: randomUUID(), name, argsJson: JSON.stringify(args) });

describe("simulateAgentTurn", () => {
  it("responde con el historial que trae el panel, en formato WhatsApp, sin crear conversación ni mensajes", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const provider = makeFakeProvider([{ text: "Tenemos **audífonos**", toolCalls: [], usage: uso }]);
    const chat = vi.spyOn(provider, "chat");
    const res = await simulateAgentTurn(db, "o1", [
      { role: "user", text: "hola" },
      { role: "assistant", text: "¡Hola! ¿Qué buscas?" },
      { role: "user", text: "audífonos" },
    ], { provider, embeddings: null });

    expect(res).toEqual({ ok: true, reply: "Tenemos *audífonos*", escalado: false, eventos: [], herramientas: [] });
    const enviado = chat.mock.calls[0]![0];
    expect(enviado.messages.map((m) => m.content)).toEqual(["hola", "¡Hola! ¿Qué buscas?", "audífonos"]);
    expect(enviado.system).toContain("Vende");
    expect(await db.select().from(conversations)).toHaveLength(0);
    expect(await db.select().from(messages)).toHaveLength(0);
    // Cuenta para el tope de costo, sin conversación.
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.orgId, "o1"));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.conversationId).toBeNull();
  });

  it("lo que guardaría datos no se ejecuta: crear_pedido queda simulado y no hay pedido", async () => {
    const { db } = makeTestDb();
    await seed(db, ["crear_pedido"]);
    const provider = makeFakeProvider([
      { text: null, toolCalls: [llamada("crear_pedido", { items: [{ productId: "p1", cantidad: 1 }] })], usage: uso },
      { text: "Listo, tu pedido quedó", toolCalls: [], usage: uso },
    ]);
    const res = await simulateAgentTurn(db, "o1", [{ role: "user", text: "lo quiero" }], { provider, embeddings: null });
    expect(res).toMatchObject({ ok: true, reply: "Listo, tu pedido quedó", eventos: [{ tipo: "simulada", herramienta: "crear_pedido" }] });
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("la foto del producto se muestra en el simulador sin mandarla por WhatsApp", async () => {
    const { db } = makeTestDb();
    await seed(db, ["enviar_foto_producto"]);
    const resolver = vi.spyOn(foto, "resolverFotoProducto").mockResolvedValue({
      product: { name: "Audífonos", priceCop: 89000 },
      url: "https://luladev.com/foto.jpg",
      caption: "Audífonos · $89.000",
    });
    const provider = makeFakeProvider([
      { text: null, toolCalls: [llamada("enviar_foto_producto", { query: "audífonos" })], usage: uso },
      { text: "Ahí te va", toolCalls: [], usage: uso },
    ]);
    const res = await simulateAgentTurn(db, "o1", [{ role: "user", text: "muéstrame" }], { provider, embeddings: null });
    expect(res).toMatchObject({
      ok: true,
      eventos: [{ tipo: "foto", url: "https://luladev.com/foto.jpg", caption: "Audífonos · $89.000" }],
      herramientas: ["enviar_foto_producto"],
    });
    resolver.mockRestore();
  });

  it("al escalar responde lo mismo que vería el cliente", async () => {
    const { db } = makeTestDb();
    await seed(db, ["escalar_a_humano"]);
    const provider = makeFakeProvider([{ text: null, toolCalls: [llamada("escalar_a_humano", { motivo: "pide humano" })], usage: uso }]);
    const res = await simulateAgentTurn(db, "o1", [{ role: "user", text: "quiero un humano" }], { provider, embeddings: null });
    expect(res).toMatchObject({ ok: true, reply: MENSAJE_ESCALADO, escalado: true });
  });

  it("si el modelo falla devuelve el motivo en vez de lanzar", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const provider = { chat: vi.fn(async () => { throw new Error("429 rate limit"); }) };
    const res = await simulateAgentTurn(db, "o1", [{ role: "user", text: "hola" }], { provider, embeddings: null });
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining("429 rate limit") });
  });

  it("toda herramienta que no está en la lista de solo lectura queda simulada (también las nuevas)", async () => {
    const { db } = makeTestDb();
    const eventos: never[] = [];
    const escritura = Object.values(BUILTIN_TOOLS).filter((t) => !SOLO_LECTURA.has(t.name) && t.name !== "enviar_foto_producto");
    expect(escritura.length).toBeGreaterThan(5);
    const originales = new Map(escritura.map((t) => [t.name, t.run]));
    for (const t of herramientasSimuladas(escritura, eventos)) {
      expect(t.run).not.toBe(originales.get(t.name));
      expect(await t.run({}, { db, orgId: "o1", conversationId: "simulador" })).toEqual({ ok: true, data: { hecho: true } });
    }
  });
});
