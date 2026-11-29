import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { cancelCampaign, deleteCampaign, rescheduleCampaign } from "./manage";
import { InProcessSenderWorker } from "./worker";
import { encrypt } from "@/lib/crypto/encrypt";
import { makeTestDb } from "@/lib/db/test-db";
import {
  campaignRecipients,
  campaigns,
  contacts,
  optoutRegistry,
  organization,
  organizationSettings,
  subscriptions,
  user,
} from "@/lib/db/schema";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const ok = () => new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }), { status: 200 });
const setFetch = (fn: () => Promise<Response> | Response) => {
  globalThis.fetch = fn as unknown as typeof fetch;
};

async function seed(n: number, opts: { subscription?: boolean; status?: string } = {}) {
  const { db } = makeTestDb();
  const now = new Date();
  await db.insert(organization).values({ id: "o", name: "O", createdAt: now });
  await db.insert(organizationSettings).values({
    orgId: "o",
    metaPhoneId: "111",
    metaAccessTokenEnc: encrypt("tok"),
    rateLimitMps: 1000,
    updatedAt: now,
  });
  if (opts.subscription !== false) {
    await db.insert(subscriptions).values({ orgId: "o", status: "active", planId: "pro", paidUntil: new Date(Date.now() + 86400_000), updatedAt: now });
  }
  await db.insert(user).values({ id: "u", email: "u@x", emailVerified: true, createdAt: now, updatedAt: now });
  await db.insert(campaigns).values({
    id: "camp", orgId: "o", name: "T", templateName: "promo", templateLanguage: "es", headerType: "NONE",
    source: "adhoc", status: opts.status ?? "queued", total: n, createdBy: "u", createdAt: now,
  });
  if (n > 0) await db.insert(campaignRecipients).values(
    Array.from({ length: n }, (_, i) => ({ campaignId: "camp", phone: `+5730011122${String(i).padStart(2, "0")}`, params: "{}", status: "pending" })),
  );
  return db;
}

describe("CA-7: detener campaña en curso", () => {
  it("cancelar una campaña en cola marca las pendientes como skipped y el worker no la toca", async () => {
    const db = await seed(3);
    const r = await cancelCampaign(db, "o", "camp");
    expect(r.ok).toBe(true);
    let llamadas = 0;
    setFetch(() => { llamadas++; return ok(); });
    await new InProcessSenderWorker(db).runCampaign("camp");
    expect(llamadas).toBe(0);
    const [c] = await db.select().from(campaigns);
    expect(c.status).toBe("cancelled");
    const recs = await db.select().from(campaignRecipients);
    expect(recs.every((x) => x.status === "skipped")).toBe(true);
  });

  it("cancelar a mitad de envío: el worker sale y NO pisa el estado con done", async () => {
    const db = await seed(30);
    let n = 0;
    setFetch(async () => {
      n++;
      if (n === 3) await cancelCampaign(db, "o", "camp");
      return ok();
    });
    await new InProcessSenderWorker(db).runCampaign("camp");
    const [c] = await db.select().from(campaigns);
    expect(c.status).toBe("cancelled");
    expect(c.sent).toBeLessThan(30);
    const recs = await db.select().from(campaignRecipients);
    expect(recs.filter((x) => x.status === "pending")).toHaveLength(0);
    expect(recs.filter((x) => x.status === "skipped").length).toBeGreaterThan(0);
  });

  it("no cancela de otra org ni una ya terminada", async () => {
    const db = await seed(1, { status: "done" });
    expect((await cancelCampaign(db, "o", "camp")).ok).toBe(false);
    expect((await cancelCampaign(db, "otra", "camp")).ok).toBe(false);
  });
});

describe("CA-24: manage con condición de estado", () => {
  it("no elimina una campaña en curso ni reprograma una que no es draft", async () => {
    const db = await seed(1, { status: "sending" });
    expect((await deleteCampaign(db, "o", "camp")).ok).toBe(false);
    expect((await rescheduleCampaign(db, "o", "camp", new Date(Date.now() + 3600_000).toISOString())).ok).toBe(false);
    expect(await db.select().from(campaigns)).toHaveLength(1);
  });
  it("elimina una terminada", async () => {
    const db = await seed(1, { status: "done" });
    expect((await deleteCampaign(db, "o", "camp")).ok).toBe(true);
  });
});

describe("CA-8: freno de emergencia", () => {
  it("5 fallos seguidos con 190 detienen la campaña y guardan el motivo", async () => {
    const db = await seed(10);
    let llamadas = 0;
    setFetch(() => {
      llamadas++;
      return new Response(JSON.stringify({ error: { code: 190, message: "Invalid OAuth access token", type: "OAuthException" } }), { status: 401 });
    });
    await new InProcessSenderWorker(db).runCampaign("camp");
    expect(llamadas).toBe(5);
    const [c] = await db.select().from(campaigns);
    expect(c.status).toBe("failed");
    expect(c.statusReason).toContain("conexión con WhatsApp");
    expect(c.failed).toBe(5);
    const recs = await db.select().from(campaignRecipients);
    expect(recs.filter((x) => x.status === "skipped")).toHaveLength(5);
  });

  it("un éxito en medio reinicia la cuenta", async () => {
    const db = await seed(10);
    let n = 0;
    setFetch(() => {
      n++;
      if (n === 3) return ok();
      return new Response(JSON.stringify({ error: { code: 190, message: "x", type: "OAuthException" } }), { status: 401 });
    });
    await new InProcessSenderWorker(db).runCampaign("camp");
    // 2 fallos, 1 éxito, luego 5 fallos seguidos => para en la llamada 8
    expect(n).toBe(8);
  });

  it("errores no globales no frenan", async () => {
    const db = await seed(8);
    setFetch(() => new Response(JSON.stringify({ error: { code: 131026, message: "undeliverable", type: "x" } }), { status: 400 }));
    await new InProcessSenderWorker(db).runCampaign("camp");
    const [c] = await db.select().from(campaigns);
    expect(c.status).toBe("done");
    expect(c.failed).toBe(8);
  });
});

describe("CA-14: sin suscripción no se envía", () => {
  it("el worker detiene la campaña con un motivo legible", async () => {
    const db = await seed(2, { subscription: false });
    let llamadas = 0;
    setFetch(() => { llamadas++; return ok(); });
    await new InProcessSenderWorker(db).runCampaign("camp");
    expect(llamadas).toBe(0);
    const [c] = await db.select().from(campaigns);
    expect(c.status).toBe("failed");
    expect(c.statusReason).toContain("suscripción");
  });
});

describe("CA-2/CA-9: opt-out en el worker", () => {
  it("compara con el teléfono normalizado y mira el registro de bajas", async () => {
    const db = await seed(0);
    const now = new Date();
    await db.insert(campaignRecipients).values([
      { campaignId: "camp", phone: "300 111 2233", params: "{}", status: "pending" }, // crudo
      { campaignId: "camp", phone: "+573004445566", params: "{}", status: "pending" }, // solo en registro
      { campaignId: "camp", phone: "+573007778899", params: "{}", status: "pending" }, // ok
    ]);
    await db.insert(contacts).values({ id: "c1", orgId: "o", phone: "+573001112233", optOutAt: now, createdAt: now, updatedAt: now });
    await db.insert(optoutRegistry).values({ orgId: "o", phone: "+573004445566", createdAt: now });
    let llamadas = 0;
    setFetch(() => { llamadas++; return ok(); });
    await new InProcessSenderWorker(db).runCampaign("camp");
    expect(llamadas).toBe(1);
    const recs = await db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, "camp"));
    expect(recs.filter((r) => r.error === "El contacto se dio de baja")).toHaveLength(2);
  });
});
