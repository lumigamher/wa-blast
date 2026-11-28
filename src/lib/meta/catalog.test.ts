import { afterEach, describe, expect, it, vi } from "vitest";
import { nombresDelCatalogo } from "./catalog";

const responde = (status: number, body: unknown) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status }));

afterEach(() => vi.restoreAllMocks());

describe("nombresDelCatalogo", () => {
  it("pide solo esos códigos al catálogo y devuelve código → nombre", async () => {
    const f = responde(200, {
      data: [
        { id: "1", retailer_id: "variant_n", name: "Audífonos · Negro" },
        { id: "2", retailer_id: "variant_r", name: "Audífonos · Rosa" },
      ],
    });
    const nombres = await nombresDelCatalogo("tok", "cat_1", ["variant_n", "variant_r", "variant_n"]);
    expect([...nombres]).toEqual([
      ["variant_n", "Audífonos · Negro"],
      ["variant_r", "Audífonos · Rosa"],
    ]);
    const [url, init] = f.mock.calls[0]!;
    const u = new URL(String(url));
    expect(u.pathname).toMatch(/\/cat_1\/products$/);
    expect(JSON.parse(u.searchParams.get("filter")!)).toEqual({ retailer_id: { is_any: ["variant_n", "variant_r"] } });
    expect(u.searchParams.get("fields")).toBe("retailer_id,name");
    // El token va en el encabezado, nunca en la URL.
    expect(u.search).not.toContain("tok");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok");
  });

  it("si Meta falla o no responde, sigue sin nombres en vez de romper el webhook", async () => {
    responde(400, { error: { message: "Missing permissions" } });
    expect((await nombresDelCatalogo("tok", "cat_1", ["a"])).size).toBe(0);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("timeout"));
    expect((await nombresDelCatalogo("tok", "cat_1", ["a"])).size).toBe(0);
  });

  it("sin catálogo o sin códigos no llama a Meta", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    expect((await nombresDelCatalogo("tok", null, ["a"])).size).toBe(0);
    expect((await nombresDelCatalogo("tok", "cat_1", [])).size).toBe(0);
    expect(f).not.toHaveBeenCalled();
  });
});
