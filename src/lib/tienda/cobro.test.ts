import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/db/test-db";
import { orders, organization } from "@/lib/db/schema";
import { cancelarCobrosVencidos } from "./cobro";

describe("cancelarCobrosVencidos", () => {
  it("cancela solo los de la tienda vencidos hace más de 48 h", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    const ahora = new Date("2026-12-10T12:00:00.000Z");
    const hace = (h: number) => new Date(ahora.getTime() - h * 3_600_000);
    const base = { orgId: "o1", createdAt: ahora, status: "pendiente" as const };
    await db.insert(orders).values([
      { ...base, id: "vencido49", paymentMethod: "efipay_tienda", linkPagoVenceAt: hace(49) },
      { ...base, id: "vencido47", paymentMethod: "efipay_tienda", linkPagoVenceAt: hace(47) },
      { ...base, id: "otro", paymentMethod: "transferencia", linkPagoVenceAt: hace(49) },
      { ...base, id: "sinVence", paymentMethod: "efipay_tienda", linkPagoVenceAt: null },
    ]);

    expect(await cancelarCobrosVencidos(db, ahora)).toBe(1);

    const estado = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0].status;
    expect(await estado("vencido49")).toBe("cancelado");
    expect(await estado("vencido47")).toBe("pendiente");
    expect(await estado("otro")).toBe("pendiente");
    expect(await estado("sinVence")).toBe("pendiente");
  });
});
