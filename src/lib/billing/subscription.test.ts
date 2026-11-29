import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { billingCheckouts, organization, subscriptionCharges, subscriptions } from "@/lib/db/schema";
import { handleEfipayWebhook } from "./efipay-webhook";
import { applyCharge, setPlan } from "./subscription";

const DIA = 24 * 3600 * 1000;

async function montar(sub?: { planId: "esencial" | "pro" | "premium"; paidUntil: Date }) {
  const { db } = makeTestDb();
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  if (sub) await db.insert(subscriptions).values({ orgId: "o1", status: "active", planId: sub.planId, paidUntil: sub.paidUntil, updatedAt: new Date() });
  return db;
}
const sub = async (db: Awaited<ReturnType<typeof montar>>) => (await db.select().from(subscriptions).where(eq(subscriptions.orgId, "o1")))[0];

describe("applyCharge", () => {
  it("suma 30 días sobre el período vigente y es idempotente por chargeId", async () => {
    const hasta = new Date(Date.now() + 10 * DIA);
    const db = await montar({ planId: "pro", paidUntil: hasta });
    const r = await applyCharge(db, { orgId: "o1", chargeId: "c1", source: "efipay", amountCop: 70997, planId: "pro" });
    expect(r.applied).toBe(true);
    expect(Math.round((r.paidUntil.getTime() - hasta.getTime()) / DIA)).toBe(30);
    const r2 = await applyCharge(db, { orgId: "o1", chargeId: "c1", source: "efipay", planId: "pro" });
    expect(r2.applied).toBe(false);
    expect((await sub(db)).paidUntil?.getTime()).toBe(r.paidUntil.getTime());
  });

  it("un checkout viejo de un plan menor aplica los días pero conserva el plan mayor vigente", async () => {
    const db = await montar({ planId: "premium", paidUntil: new Date(Date.now() + 10 * DIA) });
    await applyCharge(db, { orgId: "o1", chargeId: "viejo", source: "efipay", planId: "esencial" });
    const s = await sub(db);
    expect(s.planId).toBe("premium");
    expect(s.paidUntil!.getTime()).toBeGreaterThan(Date.now() + 39 * DIA);
  });

  it("si el plan vigente venció, el checkout sí fija el plan que pagó", async () => {
    const db = await montar({ planId: "premium", paidUntil: new Date(Date.now() - DIA) });
    await applyCharge(db, { orgId: "o1", chargeId: "c2", source: "efipay", planId: "esencial" });
    expect((await sub(db)).planId).toBe("esencial");
  });

  it("es una transacción: si falla a la mitad no queda el cargo registrado", async () => {
    const db = await montar();
    // organización inexistente: el insert de la suscripción rompe por FK después del cargo
    await expect(applyCharge(db, { orgId: "no-existe", chargeId: "c3", source: "efipay" })).rejects.toThrow();
    expect(await db.select().from(subscriptionCharges).where(eq(subscriptionCharges.id, "c3"))).toHaveLength(0);
  });
});

describe("setPlan", () => {
  it("cambia el plan y registra el cargo juntos, una sola vez", async () => {
    const db = await montar({ planId: "esencial", paidUntil: new Date(Date.now() + 5 * DIA) });
    expect((await setPlan(db, { orgId: "o1", planId: "pro", chargeId: "u1", source: "efipay" })).applied).toBe(true);
    expect((await setPlan(db, { orgId: "o1", planId: "premium", chargeId: "u1", source: "efipay" })).applied).toBe(false);
    expect((await sub(db)).planId).toBe("pro");
  });
});

describe("handleEfipayWebhook: monto del checkout", () => {
  const TOKEN = "tok";
  const evento = (amount: number) =>
    JSON.stringify({ transaction: { transaction_id: "t1", status: "approved", amount }, checkout: { id: "chk1" } });
  const firmar = (b: string) => createHmac("sha256", TOKEN).update(b).digest("hex");

  async function conCheckout() {
    const db = await montar();
    await db.insert(billingCheckouts).values({ id: "chk1", orgId: "o1", planId: "pro", kind: "subscription", amountCop: 70997, createdAt: new Date() });
    return db;
  }

  it("monto menor al del checkout: no activa nada", async () => {
    const db = await conCheckout();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const b = evento(1000);
    expect(await handleEfipayWebhook(db, b, firmar(b), TOKEN)).toEqual({ status: 200 });
    expect(await sub(db)).toBeUndefined();
    spy.mockRestore();
  });

  it("monto completo: activa el plan", async () => {
    const db = await conCheckout();
    const b = evento(70997);
    await handleEfipayWebhook(db, b, firmar(b), TOKEN);
    expect((await sub(db)).planId).toBe("pro");
  });
});
