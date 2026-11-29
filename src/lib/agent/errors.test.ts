import { describe, expect, it } from "vitest";
import { esErrorTransitorio } from "./errors";

describe("esErrorTransitorio", () => {
  it.each([429, 500, 502, 503, 529, 408])("status %i es transitorio", (status) => {
    expect(esErrorTransitorio(Object.assign(new Error("x"), { status }))).toBe(true);
  });
  it.each([400, 401, 403, 404])("status %i es permanente", (status) => {
    expect(esErrorTransitorio(Object.assign(new Error("x"), { status }))).toBe(false);
  });
  it("lee el status de errores de Gemini", () => {
    expect(esErrorTransitorio(new Error("Gemini 503: overloaded"))).toBe(true);
    expect(esErrorTransitorio(new Error("Gemini 400: bad"))).toBe(false);
  });
  it("timeouts y fallas de red son transitorios", () => {
    expect(esErrorTransitorio(Object.assign(new Error("The operation was aborted"), { name: "TimeoutError" }))).toBe(true);
    expect(esErrorTransitorio(new Error("fetch failed"))).toBe(true);
    expect(esErrorTransitorio(new Error("ECONNRESET"))).toBe(true);
  });
  it("un error desconocido sin pistas no es transitorio", () => {
    expect(esErrorTransitorio(new Error("args raros"))).toBe(false);
  });
});
