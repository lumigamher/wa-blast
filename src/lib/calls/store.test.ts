import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/db/test-db";
import { calls, conversations, organization } from "@/lib/db/schema";
import {
  countMissedCalls,
  listCalls,
  markCallConnected,
  markCallRejected,
  recordCallEvent,
} from "./store";

async function seed() {
  const { db } = makeTestDb();
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  await db.insert(conversations).values({ id: "cv1", orgId: "o1", phone: "+573001112233", lastMessageAt: new Date(), createdAt: new Date() });
  return db;
}
const base = { orgId: "o1", conversationId: "cv1", phone: "+573001112233", direction: "in" as const };
const status = async (db: Awaited<ReturnType<typeof seed>>, wacid: string) =>
  (await db.select().from(calls).where(eq(calls.wacid, wacid)))[0].status;

describe("recordCallEvent: estados terminales (IN-9)", () => {
  it("un terminate sin duración NO pisa 'rejected' puesto por la app", async () => {
    const db = await seed();
    await recordCallEvent(db, { ...base, wacid: "w1", event: "connect", ts: new Date() });
    const [row] = await db.select().from(calls);
    await markCallRejected(db, "o1", row.id);
    await recordCallEvent(db, { ...base, wacid: "w1", event: "terminate", ts: new Date() });
    expect(await status(db, "w1")).toBe("rejected");
  });

  it("un terminate sin duración NO pisa 'completed' ni 'failed'", async () => {
    const db = await seed();
    for (const st of ["completed", "failed"] as const) {
      await recordCallEvent(db, { ...base, wacid: st, event: "connect", ts: new Date() });
      await db.update(calls).set({ status: st }).where(eq(calls.wacid, st));
      await recordCallEvent(db, { ...base, wacid: st, event: "terminate", ts: new Date() });
      expect(await status(db, st)).toBe(st);
    }
  });

  it("connected + terminate sin duración pasa a completed (se contestó)", async () => {
    const db = await seed();
    await recordCallEvent(db, { ...base, wacid: "w2", event: "connect", ts: new Date() });
    const [row] = await db.select().from(calls);
    await markCallConnected(db, "o1", row.id, new Date());
    await recordCallEvent(db, { ...base, wacid: "w2", event: "terminate", ts: new Date() });
    expect(await status(db, "w2")).toBe("completed");
  });

  it("ringing + terminate sin duración sigue siendo missed", async () => {
    const db = await seed();
    await recordCallEvent(db, { ...base, wacid: "w3", event: "connect", ts: new Date() });
    await recordCallEvent(db, { ...base, wacid: "w3", event: "terminate", ts: new Date() });
    expect(await status(db, "w3")).toBe("missed");
  });
});

describe("filtros y badge (IN-19)", () => {
  it("'missed' incluye missed, rejected y failed; 'answered' incluye connected y completed", async () => {
    const db = await seed();
    const now = new Date();
    for (const st of ["missed", "rejected", "failed", "connected", "completed", "ringing"] as const) {
      await db.insert(calls).values({ id: st, orgId: "o1", conversationId: "cv1", phone: "+57", direction: "in", status: st, wacid: st, createdAt: now });
    }
    const ids = async (s: string) => (await listCalls(db, "o1", { status: s })).map((c) => c.id).sort();
    expect(await ids("missed")).toEqual(["failed", "missed", "rejected"]);
    expect(await ids("answered")).toEqual(["completed", "connected"]);
  });

  it("el badge cuenta solo los últimos 7 días", async () => {
    const db = await seed();
    await db.insert(calls).values([
      { id: "a", orgId: "o1", conversationId: "cv1", phone: "+57", direction: "in", status: "missed", wacid: "a", createdAt: new Date() },
      { id: "b", orgId: "o1", conversationId: "cv1", phone: "+57", direction: "in", status: "rejected", wacid: "b", createdAt: new Date(Date.now() - 8 * 86400_000) },
    ]);
    expect(await countMissedCalls(db, "o1")).toBe(1);
  });
});
