import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { conversationNotes, conversations, orderPayments, orders, organization } from "@/lib/db/schema";
import { createCheckout, efipayCredsFromEnv } from "@/lib/billing/efipay";
import { generarLinkPago, markOrderPaidByCheckout } from "./link";
import { buildOrderSummaryText } from "./summary";

vi.mock("@/lib/billing/efipay", async (orig) => {
  const actual = await orig<typeof import("@/lib/billing/efipay")>();
  return { ...actual, efipayCredsFromEnv: vi.fn(), createCheckout: vi.fn() };
});

async function montar(over: Partial<typeof orders.$inferInsert> = {}, pago = 10000) {
  const { db } = makeTestDb();
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  await db.insert(conversations).values({ id: "c1", orgId: "o1", phone: "+573001234567", lastMessageAt: new Date(), createdAt: new Date() });
  await db.insert(orders).values({ id: "p1", orgId: "o1", conversationId: "c1", itemsJson: "[]", totalCop: 10000, status: "pendiente", createdAt: new Date(), ...over });
  await db.insert(orderPayments).values({ id: "tx1", orgId: "o1", orderId: "p1", amountCop: pago, createdAt: new Date() });
  return db;
}
const fila = async (db: Awaited<ReturnType<typeof montar>>) => (await db.select().from(orders).where(eq(orders.id, "p1")))[0];
const notas = async (db: Awaited<ReturnType<typeof montar>>) => (await db.select().from(conversationNotes)).map((n) => n.body);

beforeEach(() => {
  vi.mocked(efipayCredsFromEnv).mockReturnValue({ apiToken: "t", officeId: "1", baseUrl: "https://x" } as never);
  vi.mocked(createCheckout).mockReset();
});

describe("markOrderPaidByCheckout: dinero", () => {
  it("monto aprobado menor al esperado: no marca pagado y deja nota", async () => {
    const db = await montar();
    expect(await markOrderPaidByCheckout(db, ["tx1"], 5000)).toBe(true);
    expect((await fila(db)).status).toBe("pendiente");
    expect((await notas(db))[0]).toContain("no se marcó pagado");
  });

  it("monto exacto: marca pagado, y un segundo aviso (pago doble) no cambia nada", async () => {
    const db = await montar({ status: "confirmado" });
    await markOrderPaidByCheckout(db, ["tx1"], 10000);
    expect((await fila(db)).status).toBe("pagado");
    await markOrderPaidByCheckout(db, ["tx1"], 10000);
    expect((await fila(db)).status).toBe("pagado");
    expect(await notas(db)).toHaveLength(0);
  });

  it("no pisa un paymentMethod que ya traía", async () => {
    const db = await montar({ paymentMethod: "transferencia" });
    await markOrderPaidByCheckout(db, ["tx1"], 10000);
    const o = await fila(db);
    expect(o.status).toBe("pagado");
    expect(o.paymentMethod).toBe("transferencia");
  });

  it("pedido cancelado con monto que cuadra: queda pagado con nota para revisar", async () => {
    const db = await montar({ status: "cancelado" });
    await markOrderPaidByCheckout(db, ["tx1"], 10000);
    expect((await fila(db)).status).toBe("pagado");
    expect(await notas(db)).toContain("Pago recibido después de cancelar; revisa");
  });

  it("pedido cancelado con monto menor: sigue cancelado y deja nota", async () => {
    const db = await montar({ status: "cancelado" });
    await markOrderPaidByCheckout(db, ["tx1"], 9000);
    expect((await fila(db)).status).toBe("cancelado");
    expect(await notas(db)).toHaveLength(1);
  });

  it("pedido cancelado sin monto verificable: no se revive en silencio", async () => {
    const db = await montar({ status: "cancelado" });
    await markOrderPaidByCheckout(db, ["tx1"]);
    expect((await fila(db)).status).toBe("cancelado");
    expect(await notas(db)).toHaveLength(1);
  });
});

describe("generarLinkPago: dinero", () => {
  it("cobra productos + envío cotizado persistido, y reutiliza el link vivo", async () => {
    const db = await montar({ shippingQuoteJson: JSON.stringify({ carrier: "Servientrega", priceCop: 12000 }) });
    vi.mocked(createCheckout).mockResolvedValueOnce({ transactionId: "tx-nuevo", checkoutUrl: "https://pay.test/1" } as never);

    const r1 = await generarLinkPago(db, { orgId: "o1", conversationId: "c1" });
    expect(r1).toEqual({ ok: true, url: "https://pay.test/1" });
    expect(vi.mocked(createCheckout).mock.calls[0][1]).toMatchObject({ amountCop: 22000, reference: "p1" });
    expect(vi.mocked(createCheckout).mock.calls[0][1].returnUrl).toMatch(/\/pago-recibido$/);

    const r2 = await generarLinkPago(db, { orgId: "o1", conversationId: "c1" });
    expect(r2).toEqual({ ok: true, url: "https://pay.test/1" });
    expect(createCheckout).toHaveBeenCalledTimes(1);
  });

  it("si cambia el monto (nueva cotización) abre otro checkout", async () => {
    const db = await montar({ shippingQuoteJson: JSON.stringify({ priceCop: 12000 }) });
    vi.mocked(createCheckout)
      .mockResolvedValueOnce({ transactionId: "tx-a", checkoutUrl: "https://pay.test/a" } as never)
      .mockResolvedValueOnce({ transactionId: "tx-b", checkoutUrl: "https://pay.test/b" } as never);
    await generarLinkPago(db, { orgId: "o1", conversationId: "c1" });
    await db.update(orders).set({ shippingQuoteJson: JSON.stringify({ priceCop: 15000 }) }).where(eq(orders.id, "p1"));
    const r = await generarLinkPago(db, { orgId: "o1", conversationId: "c1" });
    expect(r).toEqual({ ok: true, url: "https://pay.test/b" });
    expect(vi.mocked(createCheckout).mock.calls[1][1].amountCop).toBe(25000);
  });

  it("sin cotización cobra solo el total del pedido", async () => {
    const db = await montar();
    vi.mocked(createCheckout).mockResolvedValueOnce({ transactionId: "tx-s", checkoutUrl: "https://pay.test/s" } as never);
    await generarLinkPago(db, { orgId: "o1", conversationId: "c1" });
    expect(vi.mocked(createCheckout).mock.calls[0][1].amountCop).toBe(10000);
  });

  it("rechaza pedidos pagados, cancelados o cobrados en la tienda", async () => {
    for (const [over, texto] of [
      [{ status: "pagado" as const }, "ya está pagado"],
      [{ status: "cancelado" as const }, "está cancelado"],
      [{ medusaCartId: "cart_1" }, "se cobra en la tienda"],
    ] as const) {
      const db = await montar(over);
      const r = await generarLinkPago(db, { orgId: "o1", conversationId: "c1", orderId: "p1" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain(texto);
    }
    expect(createCheckout).not.toHaveBeenCalled();
  });
});

describe("resumen del pedido", () => {
  it("desglosa productos, envío y total", () => {
    const t = buildOrderSummaryText({
      id: "abcd1234zz",
      totalCop: 10000,
      itemsJson: JSON.stringify([{ nombre: "Gorra", cantidad: 1, subtotal: 10000 }]),
      shippingQuoteJson: JSON.stringify({ priceCop: 12000 }),
    });
    expect(t).toContain("Productos: $10.000");
    expect(t).toContain("Envío: $12.000");
    expect(t).toContain("Total: $22.000");
    expect(t).not.toContain("—");
  });
});
