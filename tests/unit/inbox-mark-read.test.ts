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

vi.mock("@/lib/auth/session", () => ({ requireOrg: vi.fn(async () => ({ orgId: "o1", userId: "u1" })) }));
vi.mock("@/lib/db/client", async () => ({ db: (await getTestDb()).db }));
vi.mock("@/lib/org/settings", () => ({ getOrgSettings: async () => ({ metaPhoneId: "P", metaAccessToken: "T" }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/meta/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/meta/client")>()),
  markRead: (...a: unknown[]) => markRead(...(a as [])),
}));

const { markReadAction } = await import("@/app/(app)/inbox/actions");

async function seed(prefs: { readReceipts?: boolean; typingIndicator?: boolean } | null) {
  const { db } = await getTestDb();
  await db.delete(messages);
  await db.delete(conversations);
  await db.delete(agentConfigs);
  await db.delete(organization);
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  await db.insert(conversations).values({ id: "c1", orgId: "o1", phone: "+57300", lastMessageAt: new Date(), unreadCount: 3, createdAt: new Date() });
  if (prefs) {
    await db.insert(agentConfigs).values({ orgId: "o1", enabled: true, name: "B", systemPrompt: "", provider: "openai", model: "gpt-5-mini", temperature: 0, fallbackMessage: "x", maxStepsPerTurn: 5, advancedMode: false, ...prefs, updatedAt: new Date() });
  }
  await db.insert(messages).values({ id: "m1", conversationId: "c1", orgId: "o1", direction: "in", wamid: "wamid-1", type: "text", body: "Hola", createdAt: new Date() });
  return db;
}

async function unread() {
  const { db } = await getTestDb();
  return (await db.select({ n: conversations.unreadCount }).from(conversations).where(eq(conversations.id, "c1")))[0]?.n;
}

describe("markReadAction (abrir un chat en la bandeja)", () => {
  beforeEach(() => markRead.mockClear());

  it("sin config guardada (prendido por defecto): recibo a Meta con typing", async () => {
    await seed(null);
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
});
