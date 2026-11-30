import { describe, expect, it, vi } from "vitest";
import type { Product } from "../../integrations/catalog/types";

const IPHONE: Product = {
  id: "prod_ip",
  name: "iPhone 18 Pro Max 256 GB",
  priceCop: 5800000,
  description: null,
  available: true,
  variants: [
    { id: "v_plata", label: "Plata", priceCop: 5800000, sku: null, available: true },
    { id: "v_glaciar", label: "Glaciar", priceCop: 5900000, sku: null, available: true },
    { id: "v_borgona", label: "Borgoña", priceCop: 6000000, sku: null, available: true },
    { id: "v_borgona_512", label: "Borgoña / 512 GB", priceCop: 7000000, sku: null, available: true },
  ],
  images: [
    { url: "https://cdn/ip-1.png", variantId: "v_plata" },
    { url: "https://cdn/ip-2.png", variantId: "v_glaciar" },
    { url: "https://cdn/ip-3.png", variantId: "v_borgona", variantIds: ["v_borgona_512"] },
  ],
};

vi.mock("../../integrations/catalog/config", () => ({
  getCatalogConfig: async () => ({ provider: "medusa", credentials: {}, config: {} }),
}));
vi.mock("../../integrations/catalog/index", () => ({
  getCatalogProvider: () => ({ get: async () => IPHONE, search: async () => [IPHONE] }),
}));

const { elegirVariante, resolverFotoProducto } = await import("./enviar-foto-producto");
const ctx = { db: {} as never, orgId: "o1" };

describe("elegirVariante", () => {
  const vs = IPHONE.variants ?? [];
  it("por id, por nombre sin tilde ni mayúsculas y por color común", () => {
    expect(elegirVariante(vs, { variantId: "v_glaciar" })?.label).toBe("Glaciar");
    expect(elegirVariante(vs, { variantLabel: "borgona" })?.label).toBe("Borgoña");
    expect(elegirVariante(vs, { variantLabel: "  BORGOÑA " })?.label).toBe("Borgoña");
    expect(elegirVariante(vs, { variantLabel: "iPhone Glaciar" })?.label).toBe("Glaciar");
    expect(elegirVariante(vs, { variantLabel: "celeste" })?.label).toBe("Glaciar");
    expect(elegirVariante(vs, { variantLabel: "plateado" })?.label).toBe("Plata");
  });
  it("null si no hay nada parecido", () => {
    expect(elegirVariante(vs, { variantLabel: "amarillo" })).toBeNull();
    expect(elegirVariante(vs, {})).toBeNull();
  });
});

describe("resolverFotoProducto con variantes", () => {
  it("manda la foto del Borgoña con su nombre y su precio, no la plateada", async () => {
    const r = await resolverFotoProducto({ productId: "prod_ip", variantLabel: "Borgona" }, ctx);
    expect(r).toMatchObject({ url: "https://cdn/ip-3.png" });
    if ("caption" in r) {
      expect(r.caption).toContain("Borgoña");
      expect(r.caption).toContain("$6.000.000");
    }
  });

  it("una variante que comparte la foto de su color la encuentra", async () => {
    const r = await resolverFotoProducto({ productId: "prod_ip", variantId: "v_borgona_512" }, ctx);
    expect(r).toMatchObject({ url: "https://cdn/ip-3.png" });
    if ("caption" in r) expect(r.caption).toContain("$7.000.000");
  });

  it("con variantId gana el id", async () => {
    const r = await resolverFotoProducto({ productId: "prod_ip", variantId: "v_glaciar" }, ctx);
    expect(r).toMatchObject({ url: "https://cdn/ip-2.png" });
  });

  it("sin variante manda la foto general", async () => {
    const r = await resolverFotoProducto({ productId: "prod_ip" }, ctx);
    expect(r).toMatchObject({ url: "https://cdn/ip-1.png" });
  });

  it("variante que no existe: error con las variantes reales, no la foto equivocada", async () => {
    const r = await resolverFotoProducto({ productId: "prod_ip", variantLabel: "Amarillo" }, ctx);
    expect("error" in r && r.error).toContain("Plata, Glaciar, Borgoña, Borgoña / 512 GB");
  });
});
