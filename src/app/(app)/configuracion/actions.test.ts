import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/db/test-db";
import { organization, organizationSettings } from "@/lib/db/schema";

const h = vi.hoisted(() => ({ db: null as unknown, admin: true as boolean }));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  requireOrgAdmin: async () =>
    h.admin ? { ok: true, orgId: "o1", session: {}, role: "owner" } : { ok: false, error: "Solo el dueño o un administrador de la cuenta puede hacer esto." },
}));
const getPhoneHealth = vi.fn();
vi.mock("@/lib/meta/graph", async (orig) => ({
  ...(await orig<typeof import("@/lib/meta/graph")>()),
  getPhoneHealth: (...a: unknown[]) => getPhoneHealth(...a),
}));

import { getOrgSettings } from "@/lib/org/settings";
import { saveMetaCredsAction, saveForwardUrlAction, testConnectionAction } from "./actions";

function form(o: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
}
const ids = { metaPhoneId: "111", metaWabaId: "222", metaAppId: "333" };

beforeEach(() => {
  const { db } = makeTestDb();
  const now = new Date();
  db.insert(organization).values({ id: "o1", name: "O", slug: "o1", createdAt: now }).run();
  db.insert(organizationSettings).values({ orgId: "o1", updatedAt: now }).run();
  h.db = db;
  h.admin = true;
  getPhoneHealth.mockReset();
});

describe("saveMetaCredsAction", () => {
  it("la primera vez exige token y secret", async () => {
    const r = await saveMetaCredsAction(form(ids));
    expect(r.ok).toBe(false);
  });

  it("con secretos ya guardados, vacío conserva y actualiza solo los IDs", async () => {
    await saveMetaCredsAction(form({ ...ids, metaAccessToken: "token-largo-123", metaAppSecret: "secret-largo-123" }));
    const r = await saveMetaCredsAction(form({ ...ids, metaPhoneId: "999", metaAccessToken: "", metaAppSecret: "" }));
    expect(r.ok).toBe(true);
    const s = await getOrgSettings(h.db as never, "o1");
    expect(s.metaPhoneId).toBe("999");
    expect(s.metaAccessToken).toBe("token-largo-123");
    expect(s.metaAppSecret).toBe("secret-largo-123");
  });

  it("un member (sin rol admin) recibe el aviso y no se guarda nada", async () => {
    h.admin = false;
    const r = await saveMetaCredsAction(form({ ...ids, metaAccessToken: "token-largo-123", metaAppSecret: "secret-largo-123" }));
    expect(r).toEqual({ ok: false, message: expect.stringContaining("dueño o un administrador") });
    expect((await getOrgSettings(h.db as never, "o1")).metaPhoneId).toBeNull();
  });

  it("un error interno no se filtra al usuario", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.db = { select: () => { throw new Error("SQLITE_BUSY: database is locked"); } };
    const r = await saveMetaCredsAction(form({ ...ids, metaAccessToken: "token-largo-123", metaAppSecret: "secret-largo-123" }));
    expect(r.ok).toBe(false);
    expect(r.message).not.toMatch(/SQLITE|locked/);
  });
});

describe("saveForwardUrlAction", () => {
  it("bloquea a un member", async () => {
    h.admin = false;
    expect((await saveForwardUrlAction(form({ forwardUrl: "https://x.co" }))).ok).toBe(false);
  });
});

describe("testConnectionAction", () => {
  it("si la prueba sale bien sella metaVerifiedAt", async () => {
    await saveMetaCredsAction(form({ ...ids, metaAccessToken: "token-largo-123", metaAppSecret: "secret-largo-123" }));
    getPhoneHealth.mockResolvedValue({ display_phone_number: "+57 300", verified_name: "Lula", quality_rating: "GREEN" });
    const r = await testConnectionAction();
    expect(r.ok).toBe(true);
    const [row] = (h.db as ReturnType<typeof makeTestDb>["db"]).select().from(organizationSettings).where(eq(organizationSettings.orgId, "o1")).all();
    expect(row.metaVerifiedAt).toBeInstanceOf(Date);
  });
  it("si falla no sella y devuelve mensaje genérico", async () => {
    await saveMetaCredsAction(form({ ...ids, metaAccessToken: "token-largo-123", metaAppSecret: "secret-largo-123" }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    getPhoneHealth.mockRejectedValue(new Error("ECONNRESET 10.0.0.1"));
    const r = await testConnectionAction();
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("ECONNRESET");
    const [row] = (h.db as ReturnType<typeof makeTestDb>["db"]).select().from(organizationSettings).where(eq(organizationSettings.orgId, "o1")).all();
    expect(row.metaVerifiedAt).toBeNull();
  });
});
