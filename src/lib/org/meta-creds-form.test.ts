import { describe, expect, it } from "vitest";
import { parseMetaCredsForm } from "./meta-creds-form";

const ids = { metaPhoneId: "1", metaWabaId: "2", metaAppId: "3" };

describe("parseMetaCredsForm", () => {
  it("token y secret vacíos con valores guardados = conservar", () => {
    const r = parseMetaCredsForm({ ...ids, metaAccessToken: "", metaAppSecret: "" }, { hasToken: true, hasSecret: true });
    expect(r.ok).toBe(true);
  });
  it("campos ausentes del FormData también conservan", () => {
    expect(parseMetaCredsForm(ids, { hasToken: true, hasSecret: true }).ok).toBe(true);
  });
  it("la primera vez exige token y secret", () => {
    expect(parseMetaCredsForm(ids, { hasToken: false, hasSecret: true }).ok).toBe(false);
    expect(parseMetaCredsForm({ ...ids, metaAccessToken: "x".repeat(20) }, { hasToken: false, hasSecret: false }).ok).toBe(false);
  });
  it("un token demasiado corto es inválido aunque ya haya uno guardado", () => {
    expect(parseMetaCredsForm({ ...ids, metaAccessToken: "corto" }, { hasToken: true, hasSecret: true }).ok).toBe(false);
  });
  it("exige los IDs", () => {
    expect(parseMetaCredsForm({ ...ids, metaPhoneId: "" }, { hasToken: true, hasSecret: true }).ok).toBe(false);
  });
});
