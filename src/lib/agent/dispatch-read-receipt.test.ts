import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { agentConfigs, conversations, messages, organization } from "@/lib/db/schema";

const markRead = vi.fn(async () => ({ ok: true }));

vi.mock("@/lib/meta/client", () => ({
  markRead: (...a: unknown[]) => markRead(...(a as [])),
}));
vi.mock("@/lib/meta/graph", () => ({ credsFromSettings: () => ({ token: "t", phoneNumberId: "p" }) }));
vi.mock("@/lib/org/settings", () => ({ getOrgSettings: async () => ({}) }));

const { maybeDispatchAgentTurn } = await import("./dispatch");

async function seed(prefs: { readReceipts?: boolean; typingIndicator?: boolean } = {}) {
  const { db } = makeTestDb();
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  await db.insert(conversations).values({ id: "c1", orgId: "o1", phone: "+57300", lastMessageAt: new Date(), unreadCount: 0, createdAt: new Date() });
  await db.insert(agentConfigs).values({ orgId: "o1", enabled: true, name: "B", systemPrompt: "", provider: "openai", model: "gpt-5-mini", temperature: 0, fallbackMessage: "x", maxStepsPerTurn: 5, advancedMode: false, ...prefs, updatedAt: new Date() });
  await db.insert(messages).values({ id: "m1", conversationId: "c1", orgId: "o1", direction: "in", wamid: "wamid-1", type: "text", body: "Hola", createdAt: new Date() });
  return db;
}

describe("maybeDispatchAgentTurn · interruptores de WhatsApp", () => {
  beforeEach(() => markRead.mockClear());

  it("prendidos (por defecto): leído + typing de inmediato", async () => {
    const db = await seed();
    const enqueue = vi.fn();
    await maybeDispatchAgentTurn(db, "o1", "c1", "+57300", { enqueue });
    expect(markRead).toHaveBeenCalledWith(expect.anything(), { wamid: "wamid-1", typing: true });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("typing apagado: leído sin typing", async () => {
    const db = await seed({ typingIndicator: false });
    await maybeDispatchAgentTurn(db, "o1", "c1", "+57300", { enqueue: vi.fn() });
    expect(markRead).toHaveBeenCalledWith(expect.anything(), { wamid: "wamid-1", typing: false });
  });

  it("leído apagado: no llama a Meta y sí encola el turno", async () => {
    const db = await seed({ readReceipts: false });
    const enqueue = vi.fn();
    await maybeDispatchAgentTurn(db, "o1", "c1", "+57300", { enqueue });
    expect(markRead).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});
