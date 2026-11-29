import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { messageEvents, webhookDrops } from "@/lib/db/schema";
import { countRecentDrops, pruneOldDrops, pruneOldMessageEvents, recordUnauthenticatedDrop, recordWebhookDrop } from "./webhook-drops";

describe("webhook drops", () => {
  it("registra el payload rechazado con su motivo", async () => {
    const { db } = makeTestDb();
    await recordWebhookDrop(db, { reason: "from: Required", rawBody: '{"entry":[]}' });
    const rows = await db.select().from(webhookDrops);
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toContain("from");
    expect(rows[0].rawBody).toBe('{"entry":[]}');
  });

  it("nunca lanza: registrar un descarte no puede tumbar el webhook", async () => {
    const { db, sqlite } = makeTestDb();
    sqlite.exec("DROP TABLE webhook_drops");
    await expect(recordWebhookDrop(db, { reason: "x", rawBody: "y" })).resolves.toBeUndefined();
  });

  it("recorta el payload gigante para no inflar la base", async () => {
    const { db } = makeTestDb();
    await recordWebhookDrop(db, { reason: "x", rawBody: "a".repeat(50_000) });
    const [row] = await db.select().from(webhookDrops);
    expect(row.rawBody.length).toBeLessThanOrEqual(10_000);
  });

  it("cuenta los descartes recientes para mostrarlos en Salud", async () => {
    const { db } = makeTestDb();
    await recordWebhookDrop(db, { reason: "a", rawBody: "1" });
    await recordWebhookDrop(db, { reason: "b", rawBody: "2" });
    expect(await countRecentDrops(db, 24)).toBe(2);
  });

  it("borra los descartes viejos (retención corta: llevan datos personales)", async () => {
    const { db } = makeTestDb();
    const viejo = new Date(Date.now() - 15 * 24 * 3600 * 1000);
    await db.insert(webhookDrops).values({ id: "d1", reason: "a", rawBody: "1", createdAt: viejo });
    await recordWebhookDrop(db, { reason: "b", rawBody: "2" });
    await pruneOldDrops(db, 7);
    const rows = await db.select().from(webhookDrops);
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toBe("b");
  });
});

describe("descartes sin firma y purgas", () => {
  it("recordUnauthenticatedDrop no guarda payload y dedupa el mismo motivo", async () => {
    const { db } = makeTestDb();
    await recordUnauthenticatedDrop(db, "número sin organización: 999");
    await recordUnauthenticatedDrop(db, "número sin organización: 999");
    const rows = await db.select().from(webhookDrops);
    expect(rows).toHaveLength(1);
    expect(rows[0].rawBody).toBe("");
  });

  it("recordUnauthenticatedDrop respeta el tope por hora", async () => {
    const { db } = makeTestDb();
    for (let i = 0; i < 205; i++) await recordUnauthenticatedDrop(db, `motivo ${i}`);
    expect((await db.select().from(webhookDrops)).length).toBe(200);
  });

  it("pruneOldDrops borra solo lo anterior a N días", async () => {
    const { db } = makeTestDb();
    const old = new Date(Date.now() - 8 * 86400_000);
    await db.insert(webhookDrops).values([
      { id: "a", reason: "r", rawBody: "", createdAt: old },
      { id: "b", reason: "r", rawBody: "", createdAt: new Date() },
    ]);
    expect(await pruneOldDrops(db, 7)).toBe(1);
    expect((await db.select().from(webhookDrops)).map((r) => r.id)).toEqual(["b"]);
  });

  it("pruneOldMessageEvents borra eventos de más de 60 días y conserva los recientes", async () => {
    const { db } = makeTestDb();
    await db.insert(messageEvents).values([
      { wamid: "w1", event: "sent", timestamp: new Date(Date.now() - 61 * 86400_000) },
      { wamid: "w2", event: "sent", timestamp: new Date(Date.now() - 2 * 86400_000) },
    ]);
    expect(await pruneOldMessageEvents(db, 60)).toBe(1);
    expect((await db.select().from(messageEvents)).map((r) => r.wamid)).toEqual(["w2"]);
  });
});
