import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { conversations, messages, organization } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import {
  listConversations,
  recordInboundMessage,
  recordOutboundMessage,
  updateMessageStatusByWamid,
} from "./store";
import { createLabel, setConversationLabels } from "./labels";
import { setAgentTyping } from "@/lib/agent/pause";

async function seed(db: ReturnType<typeof makeTestDb>["db"], orgId = "o1") {
  await db
    .insert(organization)
    .values({ id: orgId, name: "Org", slug: orgId, createdAt: new Date() })
    .onConflictDoNothing();

  const c_ia = "c_ia";
  await db
    .insert(conversations)
    .values({
      id: c_ia,
      orgId,
      phone: "+573001",
      status: "open",
      unreadCount: 0,
      lastMessageAt: new Date(),
      createdAt: new Date(),
      agentPaused: false,
    })
    .onConflictDoNothing();

  const c_hum = "c_hum";
  await db
    .insert(conversations)
    .values({
      id: c_hum,
      orgId,
      phone: "+573002",
      status: "open",
      unreadCount: 0,
      lastMessageAt: new Date(),
      createdAt: new Date(),
      agentPaused: true,
    })
    .onConflictDoNothing();

  return { c_ia, c_hum };
}

describe("inbox store", () => {
  it("listConversations trae agentPaused y filtra por agent ia/humano", async () => {
    const { db } = makeTestDb();
    const { c_ia, c_hum } = await seed(db);

    const all = await listConversations(db, "o1", {});
    expect(all.length).toBe(2);
    expect(all.find((c) => c.id === c_ia)).toHaveProperty("agentPaused", false);
    expect(all.find((c) => c.id === c_hum)).toHaveProperty(
      "agentPaused",
      true
    );

    const ia = await listConversations(db, "o1", { agent: "ia" });
    expect(ia.map((c) => c.id)).toContain(c_ia);
    expect(ia.map((c) => c.id)).not.toContain(c_hum);

    const hum = await listConversations(db, "o1", { agent: "humano" });
    expect(hum.map((c) => c.id)).toContain(c_hum);
    expect(hum.map((c) => c.id)).not.toContain(c_ia);
  });

  it("listConversations filtra por labelId", async () => {
    const { db } = makeTestDb();
    const { c_ia, c_hum } = await seed(db);

    const labelId = await createLabel(db, "o1", { name: "Test", color: "#000" });
    await setConversationLabels(db, "o1", c_ia, [labelId]);

    const withLabel = await listConversations(db, "o1", { labelId });
    expect(withLabel.map((c) => c.id)).toContain(c_ia);
    expect(withLabel.map((c) => c.id)).not.toContain(c_hum);
  });

  it("listConversations retorna agentTypingUntil", async () => {
    const { db } = makeTestDb();
    const { c_ia } = await seed(db);

    // Sin typing: null
    const listBefore = await listConversations(db, "o1", {});
    const convBefore = listBefore.find((c) => c.id === c_ia);
    expect(convBefore?.agentTypingUntil).toBeNull();

    // Setea typing
    const futureDate = new Date(Date.now() + 30_000);
    await setAgentTyping(db, c_ia, futureDate);

    // Verifica que listConversations lo retorna
    const listAfter = await listConversations(db, "o1", {});
    const convAfter = listAfter.find((c) => c.id === c_ia);
    expect(convAfter?.agentTypingUntil).toBeDefined();
    expect(convAfter?.agentTypingUntil?.getTime()).toBeLessThanOrEqual(futureDate.getTime());

    // Limpia typing
    await setAgentTyping(db, c_ia, null);
    const listCleared = await listConversations(db, "o1", {});
    const convCleared = listCleared.find((c) => c.id === c_ia);
    expect(convCleared?.agentTypingUntil).toBeNull();
  });
});

describe("updateMessageStatusByWamid", () => {
  async function setup() {
    const { db } = makeTestDb();
    const { c_ia } = await seed(db);
    await db.insert(messages).values({
      id: "m1", orgId: "o1", conversationId: c_ia, direction: "out", type: "text", body: "x", wamid: "w1", status: "sent", createdAt: new Date(),
    } as never);
    return db;
  }
  const st = async (db: Awaited<ReturnType<typeof setup>>) => (await db.select().from(messages))[0].status;

  it("avanza y no retrocede", async () => {
    const db = await setup();
    await updateMessageStatusByWamid(db, "o1", "w1", "read");
    await updateMessageStatusByWamid(db, "o1", "w1", "delivered");
    expect(await st(db)).toBe("read");
  });

  it("filtra por org", async () => {
    const db = await setup();
    await updateMessageStatusByWamid(db, "otra", "w1", "read");
    expect(await st(db)).toBe("sent");
  });

  it("estado nulo: cualquier estado avanza", async () => {
    const db = await setup();
    await db.update(messages).set({ status: null });
    await updateMessageStatusByWamid(db, "o1", "w1", "delivered");
    expect(await st(db)).toBe("delivered");
  });

  it("failed desde sent aplica y guarda el error", async () => {
    const db = await setup();
    await updateMessageStatusByWamid(db, "o1", "w1", "failed", "boom");
    expect(await st(db)).toBe("failed");
  });
});

describe("carrera por wamid (índice único parcial)", () => {
  const parsed = {
    type: "text",
    body: "hola",
    mediaId: null,
    payloadJson: null,
    replyToWamid: null,
  } as unknown as Parameters<typeof recordInboundMessage>[1]["parsed"];

  it("recordInboundMessage concurrente con el mismo wamid guarda una sola fila", async () => {
    const { db } = makeTestDb();
    await seed(db);
    const input = {
      orgId: "o1",
      identity: { phone: "+573009" },
      wamid: "wamid.RACE",
      parsed,
      ts: new Date(),
    };
    const [a, b] = await Promise.all([
      recordInboundMessage(db, input),
      recordInboundMessage(db, input),
    ]);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    const rows = await db.select().from(messages).where(eq(messages.wamid, "wamid.RACE"));
    expect(rows).toHaveLength(1);
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, a.conversationId));
    expect(conv.unreadCount).toBe(1);
  });

  it("recordOutboundMessage con wamid repetido no lanza y devuelve el id existente", async () => {
    const { db } = makeTestDb();
    const { c_ia } = await seed(db);
    const input = {
      orgId: "o1",
      conversationId: c_ia,
      wamid: "wamid.OUT",
      type: "text",
      body: "x",
    };
    const id1 = await recordOutboundMessage(db, input);
    const id2 = await recordOutboundMessage(db, input);
    expect(id2).toBe(id1);
    const rows = await db.select().from(messages).where(eq(messages.wamid, "wamid.OUT"));
    expect(rows).toHaveLength(1);
  });

  it("varios mensajes con wamid nulo conviven (índice parcial)", async () => {
    const { db } = makeTestDb();
    const { c_ia } = await seed(db);
    const base = { orgId: "o1", conversationId: c_ia, wamid: null, type: "text", body: "f" };
    await recordOutboundMessage(db, base);
    await recordOutboundMessage(db, base);
    const rows = await db.select().from(messages).where(eq(messages.conversationId, c_ia));
    expect(rows).toHaveLength(2);
  });
});

describe("inbox store: reapertura, preview, teléfono y status", () => {
  it("un entrante reabre una conversación resuelta, pero una reacción no", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o9", name: "O", slug: "o9", createdAt: new Date() });
    const base = { orgId: "o9", identity: { phone: "+573009998877" }, ts: new Date() };
    const r1 = await recordInboundMessage(db, {
      ...base,
      wamid: "w1",
      parsed: { type: "text", body: "hola", mediaId: null, payloadJson: null, replyToWamid: null },
    });
    await db.update(conversations).set({ status: "resolved" }).where(eq(conversations.id, r1.conversationId));
    await recordInboundMessage(db, {
      ...base,
      wamid: "w2",
      parsed: { type: "reaction", body: "👍", mediaId: null, payloadJson: null, replyToWamid: null },
    });
    const [a] = await db.select().from(conversations).where(eq(conversations.id, r1.conversationId));
    expect(a.status).toBe("resolved");
    await recordInboundMessage(db, {
      ...base,
      wamid: "w3",
      parsed: { type: "text", body: "sigo aquí", mediaId: null, payloadJson: null, replyToWamid: null },
    });
    const [b] = await db.select().from(conversations).where(eq(conversations.id, r1.conversationId));
    expect(b.status).toBe("open");
  });

  it("al reabrir un chat resuelto marca el inicio de una atención nueva; si ya estaba abierto no la mueve", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o9", name: "O", slug: "o9", createdAt: new Date() });
    const t1 = new Date(Math.floor(Date.now() / 1000) * 1000 - 86_400_000);
    const t2 = new Date(t1.getTime() + 60_000);
    const t3 = new Date(t1.getTime() + 86_400_000);
    const msg = (wamid: string, ts: Date) => ({
      orgId: "o9",
      identity: { phone: "+573009998877" },
      ts,
      wamid,
      parsed: { type: "text" as const, body: "hola", mediaId: null, payloadJson: null, replyToWamid: null },
    });
    const r1 = await recordInboundMessage(db, msg("a1", t1));
    await recordInboundMessage(db, msg("a2", t2));
    let [c] = await db.select().from(conversations).where(eq(conversations.id, r1.conversationId));
    expect(c.attentionStartedAt).toBeNull();
    await db.update(conversations).set({ status: "resolved" }).where(eq(conversations.id, r1.conversationId));
    await recordInboundMessage(db, msg("a3", t3));
    [c] = await db.select().from(conversations).where(eq(conversations.id, r1.conversationId));
    expect(c.attentionStartedAt?.getTime()).toBe(t3.getTime());
    await recordInboundMessage(db, msg("a4", new Date(t3.getTime() + 5000)));
    [c] = await db.select().from(conversations).where(eq(conversations.id, r1.conversationId));
    expect(c.attentionStartedAt?.getTime()).toBe(t3.getTime());
  });

  it("previewType trae el tipo del último mensaje y la búsqueda normaliza dígitos", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o8", name: "O", slug: "o8", createdAt: new Date() });
    await recordInboundMessage(db, {
      orgId: "o8",
      identity: { phone: "+573001234567" },
      ts: new Date(),
      wamid: "x1",
      parsed: { type: "image", body: null, mediaId: "m1", payloadJson: null, replyToWamid: null },
    });
    const todas = await listConversations(db, "o8", {});
    expect(todas[0].previewType).toBe("image");
    expect((await listConversations(db, "o8", { q: "300 123" })).length).toBe(1);
    expect((await listConversations(db, "o8", { q: "+57 300-123" })).length).toBe(1);
    expect((await listConversations(db, "o8", { q: "999 000" })).length).toBe(0);
  });

  it("updateMessageStatusByWamid devuelve false si la fila no existe", async () => {
    const { db } = makeTestDb();
    expect(await updateMessageStatusByWamid(db, "o1", "no-existe", "sent")).toBe(false);
  });
});
