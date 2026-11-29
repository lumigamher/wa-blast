import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { messageEvents, webhookDrops } from "@/lib/db/schema";
import { isCronAuthorized, pruneWebhookTables } from "./route";

const req = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

describe("isCronAuthorized", () => {
  it("acepta Authorization: Bearer", () => {
    expect(isCronAuthorized(req("http://x/c", { authorization: "Bearer abc123" }), "abc123")).toBe(true);
  });
  it("acepta ?secret= por compatibilidad", () => {
    expect(isCronAuthorized(req("http://x/c?secret=abc123"), "abc123")).toBe(true);
  });
  it("rechaza secreto incorrecto, de otro largo o ausente", () => {
    expect(isCronAuthorized(req("http://x/c", { authorization: "Bearer nope" }), "abc123")).toBe(false);
    expect(isCronAuthorized(req("http://x/c?secret=abc"), "abc123")).toBe(false);
    expect(isCronAuthorized(req("http://x/c"), "abc123")).toBe(false);
  });
  it("sin CRON_SECRET configurado rechaza todo (aunque venga vacío)", () => {
    expect(isCronAuthorized(req("http://x/c?secret="), "")).toBe(false);
    expect(isCronAuthorized(req("http://x/c", { authorization: "Bearer " }), undefined)).toBe(false);
  });
});

describe("pruneWebhookTables", () => {
  it("purga drops de más de 7 días y eventos de más de 60", async () => {
    const { db } = makeTestDb();
    const day = 86400_000;
    await db.insert(webhookDrops).values([
      { id: "viejo", reason: "r", rawBody: "", createdAt: new Date(Date.now() - 8 * day) },
      { id: "nuevo", reason: "r", rawBody: "", createdAt: new Date() },
    ]);
    await db.insert(messageEvents).values([
      { wamid: "a", event: "sent", timestamp: new Date(Date.now() - 61 * day) },
      { wamid: "b", event: "sent", timestamp: new Date(Date.now() - 59 * day) },
    ]);
    expect(await pruneWebhookTables(db)).toEqual({ drops: 1, events: 1 });
    expect((await db.select().from(webhookDrops)).map((r) => r.id)).toEqual(["nuevo"]);
    expect((await db.select().from(messageEvents)).map((r) => r.wamid)).toEqual(["b"]);
  });
});
