import { describe, expect, it, vi } from "vitest";
import { organization } from "@/lib/db/schema";

let testDb: ReturnType<typeof import("@/lib/db/test-db")["makeTestDb"]> | null = null;
async function getTestDb() {
  if (!testDb) {
    const { makeTestDb } = await import("@/lib/db/test-db");
    testDb = makeTestDb();
  }
  return testDb;
}

vi.mock("@/lib/auth/session", () => ({
  requireOrg: vi.fn(async () => ({ orgId: "o1", userId: "u1" })),
  requireOrgAdmin: vi.fn(async () => ({ ok: true, orgId: "o1", role: "owner", session: { user: { id: "u1" } } })),
}));
vi.mock("@/lib/db/client", async () => ({ db: (await getTestDb()).db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { saveWhatsappRecibosAction } = await import("@/app/(app)/configuracion/actions");
const { getAgentConfig } = await import("@/lib/agent/config");
const { updateAgentConfig } = await import("@/lib/agent/admin");

describe("saveWhatsappRecibosAction (Configuración › Meta)", () => {
  it("guarda cada interruptor por separado sin tocar el resto del agente", async () => {
    const { db } = await getTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await updateAgentConfig(db, "o1", { enabled: true, name: "Lula" });

    expect(await saveWhatsappRecibosAction({ typingIndicator: false })).toMatchObject({ ok: true });
    expect(await getAgentConfig(db, "o1")).toMatchObject({ enabled: true, name: "Lula", readReceipts: true, typingIndicator: false });

    expect(await saveWhatsappRecibosAction({ readReceipts: false })).toMatchObject({ ok: true });
    expect(await getAgentConfig(db, "o1")).toMatchObject({ readReceipts: false, typingIndicator: false });
  });

  it("rechaza valores que no son booleanos o campos ajenos", async () => {
    expect(await saveWhatsappRecibosAction({ readReceipts: "si" as never })).toMatchObject({ ok: false });
    expect(await saveWhatsappRecibosAction({ enabled: false } as never)).toMatchObject({ ok: false });
    const { db } = await getTestDb();
    expect((await getAgentConfig(db, "o1")).enabled).toBe(true);
  });
});
