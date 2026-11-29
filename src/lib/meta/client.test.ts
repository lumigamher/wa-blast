import { afterEach, describe, expect, it, vi } from "vitest";
import { classify, sendText } from "./client";
import type { DecryptedSettings } from "@/lib/org/settings";

const settings = { metaPhoneId: "123", metaAccessToken: "tok" } as DecryptedSettings;

afterEach(() => vi.restoreAllMocks());

describe("cliente Meta: errores de red", () => {
  it("un timeout no lanza: devuelve error type timeout", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(Object.assign(new Error("t"), { name: "TimeoutError" }));
    const r = await sendText(settings, { to: "+573001112233", body: "hola" });
    expect(r).toEqual({ error: { code: 0, message: "Tiempo de espera agotado con Meta", type: "timeout" } });
  });

  it("un fallo de red no lanza: devuelve error unknown distinto de timeout", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const r = await sendText(settings, { to: "+573001112233", body: "hola" });
    expect("error" in r && r.error.type).toBe("unknown");
  });

  it("un rechazo de Meta sigue clasificándose", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 130429, message: "rate" } }), { status: 429 }),
    );
    const r = await sendText(settings, { to: "+573001112233", body: "hola" });
    expect("error" in r && r.error.type).toBe("rate_limit");
  });

  it("respuesta exitosa sin messages no revienta", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const r = await sendText(settings, { to: "+573001112233", body: "hola" });
    expect("error" in r).toBe(true);
  });
});

describe("classify", () => {
  it("131047 es fuera de 24h y 131026 es no entregable (separados)", () => {
    expect(classify(131047, "x").type).toBe("outside_24h");
    expect(classify(131026, "x").type).toBe("undeliverable");
  });
});
