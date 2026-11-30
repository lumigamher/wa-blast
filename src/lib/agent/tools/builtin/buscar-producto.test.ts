import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { organization, products } from "@/lib/db/schema";
import { saveCatalogConfig } from "../../integrations/catalog/config";
import { buscarProducto } from "./buscar-producto";

describe("buscar_producto", () => {
  it("busca en catálogo interno configurado", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await db.insert(products).values({ id: "p1", orgId: "o1", name: "Cerveza Aguila", priceCop: 2500, available: true, createdAt: new Date() });
    await saveCatalogConfig(db, "o1", { provider: "internal", credentials: {}, config: {} });
    const r = await buscarProducto.run({ query: "cerveza" }, { db, orgId: "o1", conversationId: "c1" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const data = r.data as { productos: { name: string }[] };
      expect(data.productos[0].name).toBe("Cerveza Aguila");
    }
  });

  it("sin catálogo configurado → ok:false", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o2", name: "o2", slug: "o2", createdAt: new Date() });
    const r = await buscarProducto.run({ query: "x" }, { db, orgId: "o2", conversationId: "c1" });
    expect(r.ok).toBe(false);
  });

  it("con un color que no está en el nombre reintenta sin él (\"iphone lila\" encuentra el iPhone)", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o3", name: "o3", slug: "o3", createdAt: new Date() });
    await db.insert(products).values({ id: "p3", orgId: "o3", name: "iPhone 18 Pro Max 256 GB", priceCop: 5300000, available: true, createdAt: new Date() });
    await saveCatalogConfig(db, "o3", { provider: "internal", credentials: {}, config: {} });
    const r = await buscarProducto.run({ query: "iPhone 18 Pro Max lila" }, { db, orgId: "o3", conversationId: "c1" });
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.data as { productos: { name: string }[] }).productos.map((p) => p.name)).toEqual(["iPhone 18 Pro Max 256 GB"]);
  });
});

