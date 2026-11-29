import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { organization, products, productVariants } from "@/lib/db/schema";
import { calcularTotal } from "./calcular-total";

const ctx = { db: {} as never, orgId: "o1", conversationId: "c1" };

describe("calcular_total", () => {
  it("suma exacta (cantidad * precioUnitario)", async () => {
    const r = await calcularTotal.run(
      {
        items: [
          { nombre: "Cerveza", cantidad: 3, precioUnitario: 2500 },
          { nombre: "Agua", cantidad: 2, precioUnitario: 1500 },
        ],
      },
      ctx,
    );
    expect(r).toEqual({
      ok: true,
      data: {
        total: 10500,
        desglose: [
          { nombre: "Cerveza", cantidad: 3, precioUnitario: 2500, subtotal: 7500 },
          { nombre: "Agua", cantidad: 2, precioUnitario: 1500, subtotal: 3000 },
        ],
      },
    });
  });

  it("rechaza args inválidos vía schema (validación externa)", () => {
    const bad = calcularTotal.paramsSchema.safeParse({ items: [] });
    expect(bad.success).toBe(false);
  });

  describe("con productId (precio del catálogo)", () => {
    async function seed() {
      const { db } = makeTestDb();
      await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
      await db.insert(organization).values({ id: "o2", name: "o2", slug: "o2", createdAt: new Date() });
      await db.insert(products).values([
        { id: "p1", orgId: "o1", name: "Cerveza", priceCop: 2500, available: true, createdAt: new Date() },
        { id: "p-otra", orgId: "o2", name: "Ajena", priceCop: 1, available: true, createdAt: new Date() },
      ]);
      await db.insert(productVariants).values({ id: "v1", productId: "p1", orgId: "o1", label: "Six pack", priceCop: 14000, createdAt: new Date() });
      return { db, orgId: "o1", conversationId: "c1" };
    }

    it("ignora el precio que dice el modelo y usa el del catálogo (producto y variante)", async () => {
      const c = await seed();
      const r = await calcularTotal.run(
        { items: [
          { nombre: "x", cantidad: 2, productId: "p1", precioUnitario: 1 },
          { nombre: "y", cantidad: 1, productId: "p1", variantId: "v1", precioUnitario: 1 },
        ] },
        c,
      );
      expect(r).toMatchObject({ ok: true, data: { total: 19000 } });
    });

    it("error claro si el producto no existe o es de otra org, sin inventar precio", async () => {
      const c = await seed();
      for (const productId of ["nope", "p-otra"]) {
        const r = await calcularTotal.run({ items: [{ nombre: "x", cantidad: 1, productId, precioUnitario: 1 }] }, c);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("no está en el catálogo");
      }
      const v = await calcularTotal.run({ items: [{ nombre: "x", cantidad: 1, productId: "p1", variantId: "zzz" }] }, c);
      expect(v.ok).toBe(false);
    });

    it("sin productId ni precio: error", async () => {
      const c = await seed();
      const r = await calcularTotal.run({ items: [{ nombre: "Servicio", cantidad: 1 }] }, c);
      expect(r.ok).toBe(false);
    });
  });
});
