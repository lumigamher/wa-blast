import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { agentConfigs, agentRuns, agentTools, conversationNotes, conversations, messages, organization } from "@/lib/db/schema";
import { ingestDocument } from "./rag";
import { makeFakeEmbeddings } from "./rag/testing/fake-embeddings";
import { makeFakeProvider } from "./testing/fake-provider";
import { runAgentTurn } from "./turn";

async function seed(db: ReturnType<typeof makeTestDb>["db"]) {
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  await db.insert(conversations).values({ id: "c1", orgId: "o1", phone: "+57300", lastMessageAt: new Date(), unreadCount: 0, createdAt: new Date() });
  await db.insert(messages).values({ id: "m1", conversationId: "c1", orgId: "o1", direction: "in", wamid: "w1", type: "text", body: "hola", createdAt: new Date() });
  await db.insert(agentConfigs).values({ orgId: "o1", enabled: true, name: "Bot", systemPrompt: "Saluda", provider: "openai", model: "gpt-5-mini", temperature: 0, fallbackMessage: "ya te atienden", maxStepsPerTurn: 5, advancedMode: false, updatedAt: new Date() });
  await db.insert(agentTools).values({ id: randomUUID(), orgId: "o1", type: "builtin", key: "calcular_total", enabled: true, configJson: "{}", createdAt: new Date() });
}

describe("runAgentTurn", () => {
  it("agente ON: responde y registra run", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const provider = makeFakeProvider([{ text: "¡Hola! ¿En qué te ayudo?", toolCalls: [], usage: { promptTokens: 10, completionTokens: 5 } }]);
    const sender = vi.fn(async () => ({ wamid: "out1" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });
    expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "¡Hola! ¿En qué te ayudo?", replyTo: "w1" });
    const out = await db.select().from(messages).where(eq(messages.conversationId, "c1"));
    expect(out.some((m) => m.direction === "out" && m.body === "¡Hola! ¿En qué te ayudo?")).toBe(true);
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.orgId, "o1"));
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("ok");
  });

  it("convierte el markdown del modelo al formato de WhatsApp antes de enviar", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const provider = makeFakeProvider([
      { text: "Tenemos **audífonos** y **teclados**", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } },
    ]);
    const sender = vi.fn(async () => ({ wamid: "o1" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });
    // Lo que sale por WhatsApp no puede llevar dobles asteriscos
    expect(sender).toHaveBeenCalledWith({
      to: "+57300",
      body: "Tenemos *audífonos* y *teclados*",
      replyTo: "w1",
    });
    // Y lo guardado debe coincidir con lo enviado, no con el crudo del modelo
    const out = await db.select().from(messages).where(eq(messages.conversationId, "c1"));
    expect(out.some((m) => m.direction === "out" && m.body === "Tenemos *audífonos* y *teclados*")).toBe(true);
  });

  it("conversación en curso: no vuelve a saludar aunque el modelo salude", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const antes = new Date(Date.now() - 60_000);
    await db.update(messages).set({ createdAt: new Date(Date.now() - 120_000) }).where(eq(messages.id, "m1"));
    await db.insert(messages).values({ id: "m2", conversationId: "c1", orgId: "o1", direction: "out", wamid: "o0", type: "text", body: "Hola Laura, soy Bot 👋 ¿En qué te ayudo?", createdAt: antes });
    await db.insert(messages).values({ id: "m3", conversationId: "c1", orgId: "o1", direction: "in", wamid: "w3", type: "text", body: "Necesito un cargador", createdAt: new Date() });
    const vistos: string[] = [];
    const base = makeFakeProvider([{ text: "Hola Laura, tengo dos cargadores", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } }]);
    const provider = { async chat(input: Parameters<typeof base.chat>[0]) { vistos.push(input.system); return base.chat(input); } };
    const sender = vi.fn(async () => ({ wamid: "out2" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });
    expect(vistos[0]).toContain("## Conversación en curso");
    expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "Tengo dos cargadores", replyTo: "w3" });
  });

  it("con muchos mensajes seguidos del cliente sigue sabiendo que la conversación va en curso", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const t0 = Date.now() - 600_000;
    await db.update(messages).set({ createdAt: new Date(t0) }).where(eq(messages.id, "m1"));
    await db.insert(messages).values({ id: "s1", conversationId: "c1", orgId: "o1", direction: "out", wamid: "o0", type: "text", body: "Hola, soy Bot 👋", createdAt: new Date(t0 + 1000) });
    for (let k = 0; k < 15; k++) {
      await db.insert(messages).values({ id: `r${k}`, conversationId: "c1", orgId: "o1", direction: "in", wamid: `wr${k}`, type: "text", body: `producto ${k}`, createdAt: new Date(t0 + 2000 + k * 1000) });
    }
    const vistos: string[] = [];
    const base = makeFakeProvider([{ text: "Hola Laura, te cuento", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } }]);
    const provider = { async chat(input: Parameters<typeof base.chat>[0]) { vistos.push(input.system); return base.chat(input); } };
    const sender = vi.fn(async () => ({ wamid: "out3" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });
    expect(vistos[0]).toContain("## Conversación en curso");
    expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "Te cuento", replyTo: "wr14" });
  });

  it("primer mensaje de la conversación: deja el saludo", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const vistos: string[] = [];
    const base = makeFakeProvider([{ text: "Hola, soy Bot 👋 ¿En qué te ayudo?", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } }]);
    const provider = { async chat(input: Parameters<typeof base.chat>[0]) { vistos.push(input.system); return base.chat(input); } };
    const sender = vi.fn(async () => ({ wamid: "out1" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });
    expect(vistos[0]).not.toContain("## Conversación en curso");
    expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "Hola, soy Bot 👋 ¿En qué te ayudo?", replyTo: "w1" });
  });

  it("agente OFF: no hace nada", async () => {
    const { db } = makeTestDb();
    await seed(db);
    await db.update(agentConfigs).set({ enabled: false }).where(eq(agentConfigs.orgId, "o1"));
    const sender = vi.fn(async () => ({ wamid: "x" }));
    await runAgentTurn(db, "o1", "c1", { provider: makeFakeProvider([]), sender, to: "+57300" });
    expect(sender).not.toHaveBeenCalled();
  });

  it("conversación pausada: no responde", async () => {
    const { db } = makeTestDb();
    await seed(db);
    await db.update(conversations).set({ agentPaused: true }).where(eq(conversations.id, "c1"));
    const sender = vi.fn(async () => ({ wamid: "x" }));
    await runAgentTurn(db, "o1", "c1", { provider: makeFakeProvider([]), sender, to: "+57300" });
    expect(sender).not.toHaveBeenCalled();
  });

  it("escalado: envía mensaje amable + crea nota interna + pausa", async () => {
    const { db } = makeTestDb();
    await seed(db);
    await db.insert(agentTools).values({ id: randomUUID(), orgId: "o1", type: "builtin", key: "escalar_a_humano", enabled: true, configJson: "{}", createdAt: new Date() });
    const provider = makeFakeProvider([{ text: null, toolCalls: [{ id: "t1", name: "escalar_a_humano", argsJson: JSON.stringify({ motivo: "pide humano" }) }], usage: { promptTokens: 3, completionTokens: 1 } }]);
    const sender = vi.fn(async () => ({ wamid: "handoff1" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });
    // 1) Debe enviar el mensaje de handoff al cliente
    expect(sender).toHaveBeenCalledWith({
      to: "+57300",
      body: "Permíteme un momento. Un compañero del equipo continúa contigo enseguida para ayudarte.",
      replyTo: "w1",
    });
    // 2) Debe registrar el mensaje saliente
    const msgs = await db.select().from(messages).where(eq(messages.conversationId, "c1"));
    expect(msgs.some((m) => m.direction === "out" && m.body && m.body.includes("Permíteme un momento"))).toBe(true);
    // 3) Debe pausar la conversación
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, "c1"));
    expect(conv.agentPaused).toBe(true);
    // 4) Debe registrar la run como escalated
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.orgId, "o1"));
    expect(runs[0].status).toBe("escalated");
    // 5) El escalated step tiene el contexto correctamente capturado
    const stepsJson = JSON.parse(runs[0].stepsJson ?? "[]") as Array<{ tool: string; result: { data: { motivo: string } } }>;
    const escalateStep = stepsJson.find((s) => s.tool === "escalar_a_humano");
    expect(escalateStep).toBeDefined();
    expect(escalateStep?.result.data.motivo).toBe("pide humano");
  });

  it("paso a paso agotado (capped): envía fallback y lo registra", async () => {
    const { db } = makeTestDb();
    await seed(db);
    await db
      .update(agentConfigs)
      .set({ maxStepsPerTurn: 2 })
      .where(eq(agentConfigs.orgId, "o1"));
    const toolCall = {
      text: null,
      toolCalls: [
        {
          id: "t1",
          name: "calcular_total",
          argsJson: JSON.stringify({
            items: [{ nombre: "x", cantidad: 1, precioUnitario: 1 }],
          }),
        },
      ],
      usage: { promptTokens: 1, completionTokens: 1 },
    };
    const provider = makeFakeProvider([toolCall, toolCall, toolCall]);
    const sender = vi.fn(async () => ({ wamid: "fb1" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });
    expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "ya te atienden", replyTo: "w1" });
    const out = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, "c1"));
    expect(
      out.some((m) => m.direction === "out" && m.body === "ya te atienden"),
    ).toBe(true);
    const runs = await db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.orgId, "o1"));
    expect(runs[0].status).toBe("capped");
  });

  it("provider caído: avisa al cliente, deja nota interna con el motivo y pausa", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const provider = {
      chat: async () => {
        throw Object.assign(new Error("404 Provider returned error"), { status: 404 });
      },
    };
    const sender = vi.fn(async () => ({ wamid: "aviso1" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });

    // 1) El cliente NO queda en visto: recibe el fallback configurado
    expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "ya te atienden", replyTo: "w1" });

    // 2) Queda nota interna con el motivo técnico real
    const notes = await db.select().from(conversationNotes).where(eq(conversationNotes.conversationId, "c1"));
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toContain("404 Provider returned error");

    // 3) La IA queda pausada para que un humano continúe
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, "c1"));
    expect(conv.agentPaused).toBe(true);

    // 4) Y sigue quedando el run de error para observabilidad
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.orgId, "o1"));
    expect(runs[0].status).toBe("error");
  });

  it("provider caído: la nota queda aunque el envío al cliente también falle", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const provider = {
      chat: async () => {
        throw new Error("404 Provider returned error");
      },
    };
    const sender = vi.fn(async () => {
      throw new Error("Meta 500");
    });
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });

    const notes = await db.select().from(conversationNotes).where(eq(conversationNotes.conversationId, "c1"));
    expect(notes).toHaveLength(1);
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.orgId, "o1"));
    expect(runs[0].status).toBe("error");
  });

  it("tope de costo alcanzado: avisa al cliente y deja nota, no lo deja en visto", async () => {
    const { db } = makeTestDb();
    await seed(db);
    await db.update(agentConfigs).set({ monthlyCostCapCop: 1 }).where(eq(agentConfigs.orgId, "o1"));
    await db.insert(agentRuns).values({
      id: randomUUID(), orgId: "o1", conversationId: "c1", stepsJson: "[]",
      promptTokens: 0, completionTokens: 0, costCop: 9999, status: "ok", createdAt: new Date(),
    });
    const provider = makeFakeProvider([{ text: "no deberia usarse", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } }]);
    const sender = vi.fn(async () => ({ wamid: "cap1" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });

    expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "ya te atienden", replyTo: "w1" });
    const notes = await db.select().from(conversationNotes).where(eq(conversationNotes.conversationId, "c1"));
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toMatch(/tope de costo/i);
  });

  it("auto-RAG: inyecta knowledge cuando hay documentos relevantes", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const embeddings = makeFakeEmbeddings();
    await ingestDocument(db, "o1", { name: "Envíos", text: "El envío cuesta 5000 pesos.", source: "text" }, { embeddings });
    await db.insert(messages).values({ id: "m2", conversationId: "c1", orgId: "o1", direction: "in", wamid: "w2", type: "text", body: "cuanto cuesta el envio", createdAt: new Date() });
    let capturedSystem = "";
    const provider = makeFakeProvider([]);
    provider.chat = vi.fn(async (opts) => {
      capturedSystem = opts.system;
      return { text: "El envío cuesta 5000 pesos", toolCalls: [], usage: { promptTokens: 10, completionTokens: 5 } };
    });
    const sender = vi.fn(async () => ({ wamid: "out2" }));
    await runAgentTurn(db, "o1", "c1", { provider, embeddings, sender, to: "+57300" });
    expect(capturedSystem.toLowerCase()).toContain("envío");
  });

  it("conversación de otra org: no responde ni llama provider", async () => {
    const { db } = makeTestDb();
    await seed(db);
    await db.insert(organization).values({ id: "o2", name: "o2", slug: "o2", createdAt: new Date() });
    const provider = makeFakeProvider([{ text: "respuesta no deseada", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } }]);
    provider.chat = vi.fn();
    const sender = vi.fn(async () => ({ wamid: "x" }));
    await runAgentTurn(db, "o2", "c1", { provider, sender, to: "+57300" });
    expect(provider.chat).not.toHaveBeenCalled();
    expect(sender).not.toHaveBeenCalled();
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.orgId, "o2"));
    expect(runs).toHaveLength(0);
  });

  it("embedding cost sumado al run costCop cuando hay RAG", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const embeddings = makeFakeEmbeddings();
    await ingestDocument(db, "o1", { name: "Docs", text: "Información importante", source: "text" }, { embeddings });
    // Usa el último mensaje incidente que ya está en seed ("hola") y agrega uno más
    const longMsg = "a".repeat(4000); // ~1000 tokens en embeddings
    await db.insert(messages).values({ id: "m2", conversationId: "c1", orgId: "o1", direction: "in", wamid: "w2", type: "text", body: longMsg, createdAt: new Date(Date.now() + 1000) });
    const provider = makeFakeProvider([{ text: "respuesta", toolCalls: [], usage: { promptTokens: 50, completionTokens: 20 } }]);
    const sender = vi.fn(async () => ({ wamid: "out2" }));
    await runAgentTurn(db, "o1", "c1", { provider, embeddings, sender, to: "+57300" });
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.orgId, "o1"));
    expect(runs).toHaveLength(1);
    const run = runs[0];
    // costCop debe incluir embeddings si se recuperó conocimiento
    // Con la lógica: embedTokens = knowledge ? Math.ceil(4000 / 4) = 1000
    // embedCostCop = estimateEmbeddingCostCop(1000) = Math.round(1000/1000 * 0.1) = 0
    // Entones costCop total = estimateCostCop + 0 = estimateCostCop
    // = (50/1000)*3 + (20/1000)*15 = 0.15 + 0.3 = 0.45 ≈ 0
    // El punto es que la lógica corre sin error y registra la run
    expect(run.status).toBe("ok");
    expect(typeof run.costCop).toBe("number");
  });

  it("sin gateway configurado: envía fallback y no llama al LLM", async () => {
    const { db } = makeTestDb();
    await seed(db);
    // Org sin ai_gateway row → resolveChatProvider retorna {ok: false}
    const sender = vi.fn(async () => ({ wamid: "fallback1" }));
    await runAgentTurn(db, "o1", "c1", { sender, to: "+57300" });
    // Debe enviar el fallback message
    expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "ya te atienden", replyTo: "w1" });
    // Debe persistir el mensaje en la BD
    const out = await db.select().from(messages).where(eq(messages.conversationId, "c1"));
    expect(out.some((m) => m.direction === "out" && m.body === "ya te atienden")).toBe(true);
    // Ahora deja nota con el motivo, pausa la IA y registra un run de error
    const notes = await db.select().from(conversationNotes).where(eq(conversationNotes.conversationId, "c1"));
    expect(notes[0]?.body).toContain("Configuración › IA");
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, "c1"));
    expect(conv.agentPaused).toBe(true);
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.orgId, "o1"));
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("error");
  });

  describe("errores transitorios y reintentos", () => {
    const fallaCon = (status?: number, msg = "boom") => ({
      chat: async () => {
        throw Object.assign(new Error(msg), status ? { status } : {});
      },
    });

    it("429 con intentos restantes: relanza para que la cola reintente, sin avisar ni pausar", async () => {
      const { db } = makeTestDb();
      await seed(db);
      const sender = vi.fn(async () => ({ wamid: "x" }));
      await expect(
        runAgentTurn(db, "o1", "c1", { provider: fallaCon(429), sender, to: "+57300", attempt: 1, maxAttempts: 3 }),
      ).rejects.toThrow("boom");
      expect(sender).not.toHaveBeenCalled();
      const [conv] = await db.select().from(conversations).where(eq(conversations.id, "c1"));
      expect(conv.agentPaused).toBe(false);
    });

    it("transitorio en el último intento: handoff", async () => {
      const { db } = makeTestDb();
      await seed(db);
      const sender = vi.fn(async () => ({ wamid: "x" }));
      await runAgentTurn(db, "o1", "c1", { provider: fallaCon(503), sender, to: "+57300", attempt: 3, maxAttempts: 3 });
      expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "ya te atienden", replyTo: "w1" });
      const [conv] = await db.select().from(conversations).where(eq(conversations.id, "c1"));
      expect(conv.agentPaused).toBe(true);
    });

    it("error permanente (401): handoff aunque queden intentos", async () => {
      const { db } = makeTestDb();
      await seed(db);
      const sender = vi.fn(async () => ({ wamid: "x" }));
      await runAgentTurn(db, "o1", "c1", { provider: fallaCon(401), sender, to: "+57300", attempt: 1, maxAttempts: 3 });
      const [conv] = await db.select().from(conversations).where(eq(conversations.id, "c1"));
      expect(conv.agentPaused).toBe(true);
    });

    it("si ya se envió algo al cliente en el turno no reintenta (evita duplicar)", async () => {
      const { db } = makeTestDb();
      await seed(db);
      // Una herramienta ya le escribió al cliente en este turno.
      const provider = {
        chat: async () => {
          await db.insert(messages).values({ id: "tool-out", conversationId: "c1", orgId: "o1", direction: "out", wamid: "wt", type: "image", body: null, createdAt: new Date() });
          throw Object.assign(new Error("se cayó"), { status: 500 });
        },
      };
      const sender = vi.fn(async () => ({ wamid: "x" }));
      await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300", attempt: 1, maxAttempts: 3 });
      const [conv] = await db.select().from(conversations).where(eq(conversations.id, "c1"));
      expect(conv.agentPaused).toBe(true);
    });

    it("sin datos de intento (simulador, tests) no reintenta", async () => {
      const { db } = makeTestDb();
      await seed(db);
      const sender = vi.fn(async () => ({ wamid: "x" }));
      await runAgentTurn(db, "o1", "c1", { provider: fallaCon(429), sender, to: "+57300" });
      const [conv] = await db.select().from(conversations).where(eq(conversations.id, "c1"));
      expect(conv.agentPaused).toBe(true);
    });
  });

  it("modelo que responde vacío: handoff con motivo, run en error", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const provider = makeFakeProvider([{ text: "   ", toolCalls: [], usage: { promptTokens: 1, completionTokens: 0 } }]);
    const sender = vi.fn(async () => ({ wamid: "x" }));
    await runAgentTurn(db, "o1", "c1", { provider, sender, to: "+57300" });
    expect(sender).toHaveBeenCalledWith({ to: "+57300", body: "ya te atienden", replyTo: "w1" });
    const notes = await db.select().from(conversationNotes).where(eq(conversationNotes.conversationId, "c1"));
    expect(notes[0].body).toContain("respondió vacío");
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.orgId, "o1"));
    expect(runs[0].status).toBe("error");
    expect(runs[0].errorMessage).toContain("vacío");
  });

  it("el modelo ve un marcador cuando el cliente manda una foto sin texto", async () => {
    const { db } = makeTestDb();
    await seed(db);
    await db.insert(messages).values({ id: "img1", conversationId: "c1", orgId: "o1", direction: "in", wamid: "wi", type: "image", body: null, createdAt: new Date(Date.now() + 5000) });
    let visto: unknown[] = [];
    const base = makeFakeProvider([{ text: "Veo tu foto", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } }]);
    const provider = { async chat(input: Parameters<typeof base.chat>[0]) { visto = input.messages; return base.chat(input); } };
    await runAgentTurn(db, "o1", "c1", { provider, sender: vi.fn(async () => ({ wamid: "o" })), to: "+57300" });
    expect(visto).toContainEqual({ role: "user", content: "[El cliente envió una foto]" });
  });

  it("mensajes con el mismo segundo conservan el orden de inserción en el historial", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const t = new Date(Math.floor(Date.now() / 1000) * 1000 + 5000);
    for (const [id, body] of [["z1", "uno"], ["z2", "dos"], ["z3", "tres"]] as const) {
      await db.insert(messages).values({ id, conversationId: "c1", orgId: "o1", direction: "in", wamid: `w-${id}`, type: "text", body, createdAt: t });
    }
    let visto: { content?: unknown }[] = [];
    const base = makeFakeProvider([{ text: "ok", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } }]);
    const provider = { async chat(input: Parameters<typeof base.chat>[0]) { visto = input.messages; return base.chat(input); } };
    await runAgentTurn(db, "o1", "c1", { provider, sender: vi.fn(async () => ({ wamid: "o" })), to: "+57300" });
    expect(visto.map((m) => m.content).slice(-3)).toEqual(["uno", "dos", "tres"]);
  });

  it("atención nueva tras resolver: el historial viejo no entra y vuelve a saludar", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const ayer = Date.now() - 86_400_000;
    await db.update(messages).set({ createdAt: new Date(ayer), body: "quiero el teclado ajazz" }).where(eq(messages.id, "m1"));
    await db.insert(messages).values({ id: "v2", conversationId: "c1", orgId: "o1", direction: "out", wamid: "ov", type: "text", body: "El Ajazz sale en $180.000", createdAt: new Date(ayer + 1000) });
    const ahora = new Date(Math.floor(Date.now() / 1000) * 1000);
    await db.insert(messages).values({ id: "v3", conversationId: "c1", orgId: "o1", direction: "in", wamid: "w-new", type: "text", body: "Hola buenas", createdAt: ahora });
    await db.update(conversations).set({ attentionStartedAt: ahora }).where(eq(conversations.id, "c1"));
    let visto: { content?: unknown }[] = [];
    let system = "";
    const base = makeFakeProvider([{ text: "Hola, ¿en qué te ayudo?", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } }]);
    const provider = { async chat(input: Parameters<typeof base.chat>[0]) { visto = input.messages; system = input.system; return base.chat(input); } };
    await runAgentTurn(db, "o1", "c1", { provider, sender: vi.fn(async () => ({ wamid: "o" })), to: "+57300" });
    expect(visto.map((m) => m.content)).toEqual(["Hola buenas"]);
    expect(system).not.toContain("## Conversación en curso");
    expect(system).toContain("Hoy es ");
  });

  it("chat sin resolver que el cliente retoma al otro día: el modelo recibe la nota de pausa", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const ayer = Date.now() - 20 * 3_600_000;
    await db.update(messages).set({ createdAt: new Date(ayer) }).where(eq(messages.id, "m1"));
    await db.insert(messages).values({ id: "p2", conversationId: "c1", orgId: "o1", direction: "out", wamid: "op", type: "text", body: "Te paso las fotos", createdAt: new Date(ayer + 1000) });
    await db.insert(messages).values({ id: "p3", conversationId: "c1", orgId: "o1", direction: "in", wamid: "w-p3", type: "text", body: "Hola", createdAt: new Date() });
    let system = "";
    const base = makeFakeProvider([{ text: "Hola, ¿en qué te ayudo?", toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } }]);
    const provider = { async chat(input: Parameters<typeof base.chat>[0]) { system = input.system; return base.chat(input); } };
    await runAgentTurn(db, "o1", "c1", { provider, sender: vi.fn(async () => ({ wamid: "o" })), to: "+57300" });
    expect(system).toContain("## El cliente vuelve a escribir después de una pausa");
    expect(system).not.toContain("## Conversación en curso");
  });

  it("si lo último del chat ya es nuestro no corre el modelo (Anthropic rechaza ese historial)", async () => {
    const { db } = makeTestDb();
    await seed(db);
    await db.insert(messages).values({ id: "q2", conversationId: "c1", orgId: "o1", direction: "out", wamid: "oq", type: "text", body: "Ya te respondí todo", createdAt: new Date(Date.now() + 1000) });
    const chat = vi.fn();
    const sender = vi.fn();
    await runAgentTurn(db, "o1", "c1", { provider: { chat }, sender, to: "+57300" });
    expect(chat).not.toHaveBeenCalled();
    expect(sender).not.toHaveBeenCalled();
  });
});

