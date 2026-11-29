import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { agentConfigs, conversations, messages, organization } from "@/lib/db/schema";

let testDb: ReturnType<typeof import("@/lib/db/test-db")["makeTestDb"]> | null = null;
async function getTestDb() {
  if (!testDb) {
    const { makeTestDb } = await import("@/lib/db/test-db");
    testDb = makeTestDb();
  }
  return testDb;
}

const markRead = vi.fn(async () => ({ ok: true }));
const sendText = vi.fn(async () => ({ wamid: "wamid-out" }) as { wamid: string } | { error: { code: number; message: string; type: string } });

vi.mock("@/lib/auth/session", () => ({ requireOrg: vi.fn(async () => ({ orgId: "o1", userId: "u1" })) }));
vi.mock("@/lib/db/client", async () => ({ db: (await getTestDb()).db }));
vi.mock("@/lib/org/settings", () => ({ getOrgSettings: async () => ({ metaPhoneId: "P", metaAccessToken: "T" }) }));
vi.mock("@/lib/billing/gate", () => ({ checkSubscriptionGate: async () => ({ ok: true }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/meta/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/meta/client")>()),
  markRead: (...a: unknown[]) => markRead(...(a as [])),
  sendText: (...a: unknown[]) => sendText(...(a as [])),
}));

const { markReadAction, sendMessageAction } = await import("@/app/(app)/inbox/actions");

type Seed = { enabled?: boolean; paused?: boolean; readReceipts?: boolean; typingIndicator?: boolean };

async function seed({ enabled = true, paused = false, ...prefs }: Seed = {}) {
  const { db } = await getTestDb();
  await db.delete(messages);
  await db.delete(conversations);
  await db.delete(agentConfigs);
  await db.delete(organization);
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  await db.insert(conversations).values({ id: "c1", orgId: "o1", phone: "+57300", lastMessageAt: new Date(), lastIncomingAt: new Date(), unreadCount: 3, agentPaused: paused, createdAt: new Date() });
  await db.insert(agentConfigs).values({ orgId: "o1", enabled, name: "B", systemPrompt: "", provider: "openai", model: "gpt-5-mini", temperature: 0, fallbackMessage: "x", maxStepsPerTurn: 5, advancedMode: false, ...prefs, updatedAt: new Date() });
  await db.insert(messages).values({ id: "m1", conversationId: "c1", orgId: "o1", direction: "in", wamid: "wamid-1", type: "text", body: "Hola", createdAt: new Date() });
}

async function unread() {
  const { db } = await getTestDb();
  return (await db.select({ n: conversations.unreadCount }).from(conversations).where(eq(conversations.id, "c1")))[0]?.n;
}

describe("markReadAction (abrir un chat en la bandeja)", () => {
  beforeEach(() => {
    markRead.mockClear();
    sendText.mockClear();
  });

  it("conversación con el agente: recibo a Meta con typing", async () => {
    await seed();
    await markReadAction("c1");
    expect(await unread()).toBe(0);
    expect(markRead).toHaveBeenCalledWith(expect.anything(), { wamid: "wamid-1", typing: true });
  });

  it("typing apagado: recibo a Meta sin typing", async () => {
    await seed({ typingIndicator: false });
    await markReadAction("c1");
    expect(markRead).toHaveBeenCalledWith(expect.anything(), { wamid: "wamid-1", typing: false });
  });

  it("leído apagado: no llama a Meta, pero el contador interno sí baja a 0", async () => {
    await seed({ readReceipts: false });
    await markReadAction("c1");
    expect(markRead).not.toHaveBeenCalled();
    expect(await unread()).toBe(0);
  });

  it("escalada (IA pausada): abrir el chat no marca leído en WhatsApp", async () => {
    await seed({ paused: true });
    await markReadAction("c1");
    expect(markRead).not.toHaveBeenCalled();
    expect(await unread()).toBe(0);
  });

  it("IA apagada para la org: abrir el chat no marca leído en WhatsApp", async () => {
    await seed({ enabled: false });
    await markReadAction("c1");
    expect(markRead).not.toHaveBeenCalled();
  });
});

describe("respuesta del equipo (sendMessageAction)", () => {
  beforeEach(() => {
    markRead.mockClear();
    sendText.mockClear();
  });

  it("escalada: al responder el equipo se marca leído, sin typing", async () => {
    await seed({ paused: true });
    expect(await sendMessageAction("c1", "Hola, ya te ayudo")).toMatchObject({ ok: true });
    expect(markRead).toHaveBeenCalledTimes(1);
    expect(markRead).toHaveBeenCalledWith(expect.anything(), { wamid: "wamid-1", typing: false });
  });

  it("la llevaba el agente y responde el equipo: pausa la IA y marca leído, sin typing", async () => {
    await seed();
    expect(await sendMessageAction("c1", "Te atiendo yo")).toMatchObject({ ok: true });
    const { db } = await getTestDb();
    const row = (await db.select({ p: conversations.agentPaused }).from(conversations).where(eq(conversations.id, "c1")))[0];
    expect(row?.p).toBe(true);
    expect(markRead).toHaveBeenCalledWith(expect.anything(), { wamid: "wamid-1", typing: false });
  });

  it("leído apagado: responder no marca leído", async () => {
    await seed({ paused: true, readReceipts: false });
    await sendMessageAction("c1", "Hola");
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(markRead).not.toHaveBeenCalled();
  });

  it("si el envío falla no se marca leído", async () => {
    await seed({ paused: true });
    sendText.mockResolvedValueOnce({ error: { code: 1, message: "falló", type: "unknown" } });
    expect(await sendMessageAction("c1", "Hola")).toMatchObject({ ok: false });
    expect(markRead).not.toHaveBeenCalled();
  });
});
