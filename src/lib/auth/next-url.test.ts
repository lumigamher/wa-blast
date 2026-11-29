import { describe, expect, it } from "vitest";
import { loginHref, nextOrPanel, safeNext } from "./next-url";

describe("safeNext", () => {
  it("acepta rutas internas con query", () => {
    expect(safeNext("/aceptar-invitacion/abc123")).toBe("/aceptar-invitacion/abc123");
    expect(safeNext("/inbox?x=1&y=2")).toBe("/inbox?x=1&y=2");
  });
  it("rechaza URLs absolutas, protocolo relativo, backslash y vacíos", () => {
    for (const v of ["https://evil.com", "//evil.com", "/\\evil.com", "evil.com", "javascript:alert(1)", "", null, undefined, "/ok\nSet-Cookie: x"]) {
      expect(safeNext(v as string | null | undefined), String(v)).toBeNull();
    }
  });
  it("nextOrPanel cae a /panel", () => {
    expect(nextOrPanel("//evil.com")).toBe("/panel");
    expect(nextOrPanel("/pedidos")).toBe("/pedidos");
  });
  it("loginHref codifica el destino", () => {
    expect(loginHref("/aceptar-invitacion/a b")).toBe("/login?next=%2Faceptar-invitacion%2Fa%20b");
    expect(loginHref("https://x.co")).toBe("/login");
  });
});
