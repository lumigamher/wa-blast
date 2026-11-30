import { describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { organization, organizationSettings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { MetaPhoneIdEnUso, getOrgSettings, saveMetaCreds, stampMetaVerified } from "./settings";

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

describe("saveMetaCreds · número de Meta único (CF-4)", () => {
  it("rechaza un Phone number ID que ya usa otra org y deja la suya intacta", async () => {
    const db = seed();
    db.insert(organization).values({ id: "o2", name: "O2", slug: "o2", createdAt: now }).run();
    db.insert(organizationSettings).values({ orgId: "o2", updatedAt: now }).run();
    await saveMetaCreds(db as never, "o1", { metaPhoneId: "123", metaWabaId: "w", metaAppId: "a" });
    await expect(
      saveMetaCreds(db as never, "o2", { metaPhoneId: "123", metaWabaId: "w2", metaAppId: "a2" }),
    ).rejects.toBeInstanceOf(MetaPhoneIdEnUso);
    const o2 = await getOrgSettings(db as never, "o2");
    expect(o2.metaPhoneId).toBeNull();
    // La misma org puede volver a guardar su propio número.
    await saveMetaCreds(db as never, "o1", { metaPhoneId: "123", metaWabaId: "w3", metaAppId: "a" });
  });

  it("el índice único frena el duplicado aunque se salte la validación", () => {
    const db = seed();
    db.insert(organization).values({ id: "o2", name: "O2", slug: "o2", createdAt: now }).run();
    db.update(organizationSettings).set({ metaPhoneId: "999" }).where(eq(organizationSettings.orgId, "o1")).run();
    expect(() =>
      db.insert(organizationSettings).values({ orgId: "o2", metaPhoneId: "999", updatedAt: now }).run(),
    ).toThrow();
  });
});

