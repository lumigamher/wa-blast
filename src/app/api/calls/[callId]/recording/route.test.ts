import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { calls, conversations, mediaAssets, organization } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

const testDb = makeTestDb().db;
const dir = mkdtempSync(`${tmpdir()}/rec-`);
vi.mock("@/lib/db/client", () => ({ get db() { return testDb; } }));
vi.mock("@/lib/auth/session", () => ({ requireOrg: async () => ({ orgId: "o1" }) }));
vi.mock("@/lib/env", () => ({ env: { get MEDIA_DIR() { return dir; }, BETTER_AUTH_URL: "http://x" } }));

import { POST } from "./route";

const call = (id: string, body: BodyInit, headers: Record<string, string> = {}) =>
  POST(new Request("http://x/r", { method: "POST", body, headers }), { params: Promise.resolve({ callId: id }) });

beforeEach(async () => {
  await testDb.delete(calls);
  await testDb.delete(conversations);
  await testDb.delete(organization);
  await testDb.insert(organization).values([
    { id: "o1", name: "o1", slug: "o1", createdAt: new Date() },
    { id: "o2", name: "o2", slug: "o2", createdAt: new Date() },
  ]);
  await testDb.insert(conversations).values({ id: "cv", orgId: "o1", phone: "+57", lastMessageAt: new Date(), createdAt: new Date() });
  await testDb.insert(calls).values([
    { id: "ok", orgId: "o1", conversationId: "cv", phone: "+57", direction: "in", status: "completed", wacid: "w1", createdAt: new Date() },
    { id: "sonando", orgId: "o1", conversationId: "cv", phone: "+57", direction: "in", status: "ringing", wacid: "w2", createdAt: new Date() },
  ]);
});

describe("POST /api/calls/[callId]/recording", () => {
  it("content-length mayor a 50 MB: 413 sin leer el cuerpo", async () => {
    const r = await call("ok", "x", { "content-length": String(51 * 1024 * 1024) });
    expect(r.status).toBe(413);
  });

  it("llamada de otra org o inexistente: 404", async () => {
    expect((await call("nope", "abc")).status).toBe(404);
  });

  it("llamada que sigue sonando: 409", async () => {
    expect((await call("sonando", "abc")).status).toBe(409);
  });

  it("cuerpo vacío: 400", async () => {
    expect((await call("ok", "")).status).toBe(400);
  });

  it("guarda y, al reemplazar, borra el asset anterior (fila y archivo)", async () => {
    const r1 = await call("ok", "primera");
    const { mediaId: m1 } = (await r1.json()) as { mediaId: string };
    const [a1] = await testDb.select().from(mediaAssets).where(eq(mediaAssets.id, m1));
    const r2 = await call("ok", "segunda");
    const { mediaId: m2 } = (await r2.json()) as { mediaId: string };
    expect(m2).not.toBe(m1);
    expect(await testDb.select().from(mediaAssets).where(eq(mediaAssets.id, m1))).toHaveLength(0);
    expect(existsSync(a1.path)).toBe(false);
    const [c] = await testDb.select().from(calls).where(eq(calls.id, "ok"));
    expect(c.recordingMediaId).toBe(m2);
  });
});
