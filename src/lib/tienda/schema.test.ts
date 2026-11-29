import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/db/test-db";
import { orders, organization } from "@/lib/db/schema";

describe("pedidos con datos de Medusa", () => {
  it("guarda y lee los datos de Medusa del pedido", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    const vence = new Date("2026-12-01T15:00:00.000Z");
    await db.insert(orders).values({
      id: "p1",
      orgId: "o1",
      createdAt: new Date(),
      medusaCartId: "cart_01",
      medusaOrderId: "order_01",
      medusaDisplayId: 1234,
      medusaOrderUrl: "https://admin.luladev.com/app/orders/order_01",
      linkPagoUrl: "https://pagos.efipay.co/abc",
      linkPagoVenceAt: vence,
    });
    const [fila] = await db.select().from(orders).where(eq(orders.id, "p1"));
    expect(fila.medusaCartId).toBe("cart_01");
    expect(fila.medusaOrderId).toBe("order_01");
    expect(fila.medusaDisplayId).toBe(1234);
    expect(fila.medusaOrderUrl).toBe("https://admin.luladev.com/app/orders/order_01");
    expect(fila.linkPagoUrl).toBe("https://pagos.efipay.co/abc");
    expect(fila.linkPagoVenceAt).toBeInstanceOf(Date);
    expect(fila.linkPagoVenceAt?.getTime()).toBe(vence.getTime());
  });
});
