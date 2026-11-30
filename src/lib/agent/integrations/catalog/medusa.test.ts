import { afterEach, describe, expect, it, vi } from "vitest";
import { makeMedusaCatalog } from "./medusa";

afterEach(() => vi.restoreAllMocks());

const PRODUCTS = {
  products: [
    {
      id: "prod_1",
      title: "Teclado mecánico KOKO",
      description: "RGB",
      thumbnail: "https://cdn/x/thumb.jpg",
      images: [{ url: "https://cdn/x/thumb.jpg" }, { url: "https://cdn/x/2.jpg" }],
      variants: [
        {
          id: "var_a",
          title: "Switch rojo",
          sku: "KOKO-R",
          calculated_price: { calculated_amount: 189900 },
          inventory_quantity: 5,
          manage_inventory: true,
        },
        {
          id: "var_b",
          title: "Switch azul",
          sku: "KOKO-B",
          calculated_price: { calculated_amount: 179900 },
          inventory_quantity: 0,
          allow_backorder: false,
          manage_inventory: true,
        },
      ],
    },
  ],
};

function mockFetch(handler: (url: string) => unknown) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = String(input);
    return Promise.resolve(new Response(JSON.stringify(handler(url)), { status: 200 }));
  });
}

describe("medusa catalog", () => {
  it("search y get piden el inventario de las variantes (Medusa no lo manda por defecto)", async () => {
    const spy = mockFetch((url) =>
      url.includes("/store/regions")
        ? { regions: [{ id: "reg_1" }] }
        : url.includes("/store/products/")
          ? { product: PRODUCTS.products[0] }
          : PRODUCTS,
    );
    const cat = makeMedusaCatalog({ backendUrl: "https://api.elman.com", publishableKey: "pk_test" });
    await cat.search({ query: "compresor" });
    await cat.get("prod_1");
    const pedidos = spy.mock.calls.map(([u]) => new URL(String(u))).filter((u) => u.pathname.startsWith("/store/products"));
    expect(pedidos).toHaveLength(2);
    for (const u of pedidos) expect(u.searchParams.get("fields")).toContain("+variants.inventory_quantity");
  });

  it("si Medusa rechaza la consulta con inventario, repite sin él y el catálogo sigue respondiendo", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === "/store/regions") return Promise.resolve(new Response(JSON.stringify({ regions: [{ id: "reg_1" }] })));
      if (url.searchParams.get("fields")?.includes("inventory_quantity")) {
        return Promise.resolve(new Response(JSON.stringify({ message: "Sales channel is not associated with any stock location" }), { status: 400 }));
      }
      const sinCantidad: Record<string, unknown> = { ...PRODUCTS.products[0].variants[0] };
      delete sinCantidad.inventory_quantity;
      return Promise.resolve(new Response(JSON.stringify({ products: [{ ...PRODUCTS.products[0], variants: [sinCantidad] }] })));
    });
    const cat = makeMedusaCatalog({ backendUrl: "https://api.elman.com", publishableKey: "pk_test" });
    const res = await cat.search({ query: "teclado" });
    expect(res).toHaveLength(1);
    expect(res[0].available).toBe(false); // sin inventario conocido, como antes
    expect(spy.mock.calls.filter(([u]) => String(u).includes("/store/products"))).toHaveLength(2);
  });

  it("una variante con inventario administrado y 2 unidades queda disponible; sin cantidad, agotada", async () => {
    const variante = { id: "v1", title: "Única", calculated_price: { calculated_amount: 89000 }, manage_inventory: true, allow_backorder: false };
    mockFetch((url) =>
      url.includes("/store/regions")
        ? { regions: [{ id: "reg_1" }] }
        : {
            products: [
              { id: "p1", title: "Compresor con stock", variants: [{ ...variante, inventory_quantity: 2 }] },
              { id: "p2", title: "Compresor sin dato", variants: [variante] },
            ],
          },
    );
    const cat = makeMedusaCatalog({ backendUrl: "https://api.elman.com", publishableKey: "pk_test" });
    const res = await cat.search({ query: "compresor" });
    expect(res.map((p) => [p.name, p.available])).toEqual([
      ["Compresor con stock", true],
      ["Compresor sin dato", false],
    ]);
  });

  it("search mapea producto con variantes, imágenes y precio menor", async () => {
    mockFetch((url) =>
      url.includes("/store/regions") ? { regions: [{ id: "reg_1" }] } : PRODUCTS,
    );
    const cat = makeMedusaCatalog({
      backendUrl: "https://api.elman.com",
      publishableKey: "pk_test",
    });
    const res = await cat.search({ query: "teclado" });

    expect(res).toHaveLength(1);
    const p = res[0];
    expect(p.id).toBe("prod_1");
    expect(p.name).toBe("Teclado mecánico KOKO");
    expect(p.priceCop).toBe(179900); // menor variante válida
    expect(p.available).toBe(true); // var_a tiene stock
    expect(p.variants).toHaveLength(2);
    expect(p.variants?.[1]).toMatchObject({ id: "var_b", available: false });
    expect(p.images).toHaveLength(2); // thumb dedupe
  });

  it("manda x-publishable-api-key y region_id en /store/products", async () => {
    const fetchMock = mockFetch((url) =>
      url.includes("/store/regions") ? { regions: [{ id: "reg_1" }] } : PRODUCTS,
    );
    const cat = makeMedusaCatalog({
      backendUrl: "https://api.elman.com",
      publishableKey: "pk_test",
    });
    await cat.search({ query: "teclado" });

    const productsCall = fetchMock.mock.calls.find((c) =>
      String(c[0]).includes("/store/products"),
    );
    expect(String(productsCall?.[0])).toContain("region_id=reg_1");
    const headers = (productsCall?.[1] as RequestInit | undefined)?.headers as Record<string, string>;
    expect(headers["x-publishable-api-key"]).toBe("pk_test");
  });

  it("usa regionId de config sin llamar a /store/regions", async () => {
    const fetchMock = mockFetch(() => PRODUCTS);
    const cat = makeMedusaCatalog({
      backendUrl: "https://api.elman.com",
      publishableKey: "pk_test",
      regionId: "reg_cfg",
    });
    await cat.search({ query: "x" });
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/store/regions"))).toBe(false);
    const productsCall = fetchMock.mock.calls.find((c) => String(c[0]).includes("/store/products"));
    expect(String(productsCall?.[0])).toContain("region_id=reg_cfg");
  });

  it("descarta producto sin variantes con precio válido", async () => {
    mockFetch((url) =>
      url.includes("/store/regions")
        ? { regions: [{ id: "reg_1" }] }
        : { products: [{ id: "p", title: "Sin precio", variants: [{ id: "v" }] }] },
    );
    const cat = makeMedusaCatalog({ backendUrl: "https://api.elman.com", publishableKey: "pk" });
    expect(await cat.search({ query: "x" })).toEqual([]);
  });

  it("error de red → [] en search y null en get", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("boom"));
    const cat = makeMedusaCatalog({ backendUrl: "https://api.elman.com", publishableKey: "pk", regionId: "r" });
    expect(await cat.search({ query: "x" })).toEqual([]);
    expect(await cat.get("p")).toBeNull();
  });

  it("get mapea un producto por id", async () => {
    mockFetch(() => ({ product: PRODUCTS.products[0] }));
    const cat = makeMedusaCatalog({ backendUrl: "https://api.elman.com", publishableKey: "pk", regionId: "r" });
    const p = await cat.get("prod_1");
    expect(p?.id).toBe("prod_1");
    expect(p?.priceCop).toBe(179900);
  });

  it("la foto de cada color (variants.thumbnail) queda marcada con su variantId", async () => {
    const IPHONE = {
      products: [
        {
          id: "prod_ip",
          title: "iPhone 18 Pro Max 256 GB",
          thumbnail: "https://cdn/ip-1.png",
          images: [{ url: "https://cdn/ip-1.png" }, { url: "https://cdn/ip-2.png" }, { url: "https://cdn/ip-3.png" }],
          variants: [
            { id: "v_plata", title: "Plata", thumbnail: "https://cdn/ip-1.png", calculated_price: { calculated_amount: 6000000 } },
            { id: "v_glaciar", title: "Glaciar", thumbnail: "https://cdn/ip-2.png", calculated_price: { calculated_amount: 6000000 } },
            { id: "v_borgona", title: "Borgoña", thumbnail: "https://cdn/ip-3.png", calculated_price: { calculated_amount: 6000000 } },
          ],
        },
      ],
    };
    const fetchMock = mockFetch((url) => (url.includes("/store/regions") ? { regions: [{ id: "reg_1" }] } : IPHONE));
    const cat = makeMedusaCatalog({ backendUrl: "https://api.x.com", publishableKey: "pk" });
    const [p] = await cat.search({ query: "iphone" });

    expect(p.images).toHaveLength(3);
    expect(p.images[0].url).toBe("https://cdn/ip-1.png");
    expect(p.images.find((i) => i.variantId === "v_borgona")?.url).toBe("https://cdn/ip-3.png");
    expect(p.images.find((i) => i.variantId === "v_glaciar")?.url).toBe("https://cdn/ip-2.png");
    const pedido = new URL(String(fetchMock.mock.calls.find((c) => String(c[0]).includes("/store/products"))?.[0]));
    expect(pedido.searchParams.get("fields")).toContain("+variants.thumbnail");
  });

  it("si Medusa rechaza los campos nuevos, cae a la consulta legado sin romper el catálogo", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname.includes("/store/regions")) {
        return Promise.resolve(new Response(JSON.stringify({ regions: [{ id: "reg_1" }] }), { status: 200 }));
      }
      const fields = url.searchParams.get("fields") ?? "";
      if (fields.includes("+variants.thumbnail")) return Promise.resolve(new Response("{}", { status: 400 }));
      return Promise.resolve(new Response(JSON.stringify(PRODUCTS), { status: 200 }));
    });
    const cat = makeMedusaCatalog({ backendUrl: "https://api.x.com", publishableKey: "pk" });
    const res = await cat.search({ query: "teclado" });
    expect(res).toHaveLength(1);
  });

  it("color × talla: las tallas que comparten la foto del color la encuentran todas", async () => {
    const CAMISA = {
      products: [
        {
          id: "prod_c",
          title: "Camisa",
          thumbnail: "https://cdn/c-azul.png",
          images: [{ url: "https://cdn/c-azul.png" }, { url: "https://cdn/c-rojo.png" }],
          variants: [
            { id: "az_s", title: "Azul / S", thumbnail: "https://cdn/c-azul.png", calculated_price: { calculated_amount: 50000 } },
            { id: "ro_s", title: "Rojo / S", thumbnail: "https://cdn/c-rojo.png", calculated_price: { calculated_amount: 50000 } },
            { id: "ro_m", title: "Rojo / M", thumbnail: "https://cdn/c-rojo.png", calculated_price: { calculated_amount: 50000 } },
          ],
        },
      ],
    };
    mockFetch((url) => (url.includes("/store/regions") ? { regions: [{ id: "reg_1" }] } : CAMISA));
    const cat = makeMedusaCatalog({ backendUrl: "https://api.x.com", publishableKey: "pk" });
    const [p] = await cat.search({ query: "camisa" });
    const foto = (id: string) => p.images.find((i) => i.variantId === id || i.variantIds?.includes(id))?.url;
    expect(foto("ro_s")).toBe("https://cdn/c-rojo.png");
    expect(foto("ro_m")).toBe("https://cdn/c-rojo.png");
    expect(foto("az_s")).toBe("https://cdn/c-azul.png");
    expect(p.images).toHaveLength(2);
  });

  it("si Medusa está caído no repite la consulta tres veces", async () => {
    let productos = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.includes("/store/regions")) {
        return Promise.resolve(new Response(JSON.stringify({ regions: [{ id: "reg_1" }] }), { status: 200 }));
      }
      productos++;
      return Promise.resolve(new Response("{}", { status: 503 }));
    });
    const cat = makeMedusaCatalog({ backendUrl: "https://api.x.com", publishableKey: "pk" });
    expect(await cat.search({ query: "x" })).toEqual([]);
    expect(productos).toBe(1);
  });
});
