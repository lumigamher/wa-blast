import { describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { organization, organizationSettings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getOrgSettings, saveMetaCreds, stampMetaVerified } from "./settings";

const now = new Date();

function seed() {
  const { db } = makeTestDb();
  db.insert(organization).values({ id: "o1", name: "O", slug: "o1", createdAt: now }).run();
  db.insert(organizationSettings).values({ orgId: "o1", updatedAt: now }).run();
  return db;
}

describe("getOrgSettings · campos cifrados corruptos", () => {
  it("devuelve null en el campo que no se puede descifrar y registra el error", async () => {
    const db = seed();
    await saveMetaCreds(db as never, "o1", {
      metaPhoneId: "p", metaWabaId: "w", metaAppId: "a",
      metaAccessToken: "token-valido-123", metaAppSecret: "secret-valido-123",
    });
    db.update(organizationSettings).set({ metaAccessTokenEnc: "basura-no-cifrada" }).where(eq(organizationSettings.orgId, "o1")).run();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = await getOrgSettings(db as never, "o1");
    expect(s.metaAccessToken).toBeNull();
    expect(s.metaAppSecret).toBe("secret-valido-123");
    expect(s.metaPhoneId).toBe("p");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("saveMetaCreds · conservar secretos", () => {
  it("sin token ni secret conserva los guardados y actualiza los IDs", async () => {
    const db = seed();
    await saveMetaCreds(db as never, "o1", {
      metaPhoneId: "p", metaWabaId: "w", metaAppId: "a",
      metaAccessToken: "token-valido-123", metaAppSecret: "secret-valido-123",
    });
    await saveMetaCreds(db as never, "o1", { metaPhoneId: "p2", metaWabaId: "w", metaAppId: "a", metaAccessToken: "", metaAppSecret: "" });
    const s = await getOrgSettings(db as never, "o1");
    expect(s.metaPhoneId).toBe("p2");
    expect(s.metaAccessToken).toBe("token-valido-123");
    expect(s.metaAppSecret).toBe("secret-valido-123");
  });
  it("con token nuevo lo reemplaza", async () => {
    const db = seed();
    await saveMetaCreds(db as never, "o1", { metaPhoneId: "p", metaWabaId: "w", metaAppId: "a", metaAccessToken: "viejo-viejo-1", metaAppSecret: "secret-valido-123" });
    await saveMetaCreds(db as never, "o1", { metaPhoneId: "p", metaWabaId: "w", metaAppId: "a", metaAccessToken: "nuevo-nuevo-1" });
    expect((await getOrgSettings(db as never, "o1")).metaAccessToken).toBe("nuevo-nuevo-1");
  });
});

describe("stampMetaVerified", () => {
  it("sella metaVerifiedAt", async () => {
    const db = seed();
    await stampMetaVerified(db as never, "o1");
    expect((await getOrgSettings(db as never, "o1")).metaVerifiedAt).toBeInstanceOf(Date);
  });
});
