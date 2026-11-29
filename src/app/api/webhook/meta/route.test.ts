import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { webhookDrops } from "@/lib/db/schema";

vi.mock("@/lib/db/client", () => ({ get db() { return testDb; } }));
const testDb = makeTestDb().db;
const resolve = vi.fn();
vi.mock("@/lib/org/resolve-by-phone-id", () => ({ resolveOrgByPhoneId: (_d: unknown, p: string) => resolve(p) }));
const handleStatusEvent = vi.fn(async () => {});
const handleInboundMessage = vi.fn(async () => {});
vi.mock("@/lib/meta/webhook-handlers", async () => {
  class StatusNotFoundYet extends Error {}
  return {
    StatusNotFoundYet,
    handleStatusEvent: (...a: unknown[]) => handleStatusEvent(...(a as [])),
    handleInboundMessage: (...a: unknown[]) => handleInboundMessage(...(a as [])),
    handleCallEvent: vi.fn(),
    handleCallPermissionReply: vi.fn(),
  };
});
const forwardWebhook = vi.fn(async () => {});
vi.mock("@/lib/meta/forward", () => ({ forwardWebhook: (...a: unknown[]) => forwardWebhook(...(a as [])) }));

import { POST } from "./route";

const sign = (body: string, secret: string) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const org = (orgId: string, secret: string | null) => ({ orgId, metaAppSecret: secret, optoutKeywords: [], forwardUrl: null });
const payload = (...phoneIds: string[]) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "e",
        changes: phoneIds.map((p) => ({
          field: "messages",
          value: { metadata: { phone_number_id: p }, statuses: [{ id: "w", status: "sent", timestamp: "1" }] },
        })),
      },
    ],
  });
const post = (body: string, sig?: string) =>
  POST(new Request("http://x/api/webhook/meta", { method: "POST", body, headers: sig ? { "x-hub-signature-256": sig } : {} }));
const drops = () => testDb.select().from(webhookDrops);

beforeEach(async () => {
  resolve.mockReset();
  handleStatusEvent.mockClear();
  forwardWebhook.mockClear();
  await testDb.delete(webhookDrops);
});

describe("POST /api/webhook/meta", () => {
  it("JSON inválido sin firma: 200 y NO guarda el cuerpo", async () => {
    const r = await post("{no es json " + "x".repeat(500));
    expect(r.status).toBe(200);
    const rows = await drops();
    expect(rows).toHaveLength(1);
    expect(rows[0].rawBody).toBe("");
  });

  it("cuerpo mayor a 1 MB: 413", async () => {
    const r = await post("a".repeat(1_000_001));
    expect(r.status).toBe(413);
  });

  it("schema inválido con firma falsa: no guarda el cuerpo", async () => {
    resolve.mockResolvedValue(org("o1", "s1"));
    const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "1" } } }] }] });
    const r = await post(body, "sha256=00");
    expect(r.status).toBe(401);
    expect(await drops()).toHaveLength(0);
  });

  it("schema inválido con firma válida: se guarda el cuerpo para diagnóstico", async () => {
    resolve.mockResolvedValue(org("o1", "s1"));
    const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "1" } } }] }] });
    const r = await post(body, sign(body, "s1"));
    expect(r.status).toBe(200);
    const rows = await drops();
    expect(rows).toHaveLength(1);
    expect(rows[0].rawBody).toBe(body);
  });

  it("número sin organización deja drop sin payload", async () => {
    resolve.mockResolvedValue(null);
    const r = await post(payload("999"));
    expect(r.status).toBe(200);
    const rows = await drops();
    expect(rows[0].reason).toContain("número sin organización");
    expect(rows[0].rawBody).toBe("");
  });

  it("organización sin App Secret deja drop", async () => {
    resolve.mockResolvedValue(org("o1", null));
    await post(payload("111"));
    expect((await drops())[0].reason).toContain("sin App Secret");
  });

  it("un change de otro número que no valida la firma se descarta", async () => {
    resolve.mockImplementation(async (p: string) => (p === "111" ? org("o1", "s1") : org("o2", "s2")));
    const body = payload("111", "222");
    const r = await post(body, sign(body, "s1"));
    expect(r.status).toBe(200);
    expect(handleStatusEvent).toHaveBeenCalledTimes(1);
    expect((handleStatusEvent.mock.calls[0] as unknown[])[1]).toBe("o1");
    expect((await drops())[0].reason).toContain("otro número");
  });

  it("un change de otro número cuya org también valida la firma se procesa con SU org", async () => {
    resolve.mockImplementation(async (p: string) => (p === "111" ? org("o1", "s") : org("o2", "s")));
    const body = payload("111", "222");
    await post(body, sign(body, "s"));
    expect(handleStatusEvent.mock.calls.map((c) => (c as unknown[])[1])).toEqual(["o1", "o2"]);
  });

  it("reenvía el lote cuando todos los changes son de la org que firmó", async () => {
    resolve.mockImplementation(async () => ({ ...org("o1", "s"), forwardUrl: "https://a.co/hook" }));
    const body = payload("111", "111");
    await post(body, sign(body, "s"));
    expect(forwardWebhook).toHaveBeenCalledTimes(1);
    expect((forwardWebhook.mock.calls[0] as unknown[])[1]).toBe("https://a.co/hook");
  });

  it("NO reenvía un lote con changes de otra org (filtraría sus datos)", async () => {
    resolve.mockImplementation(async (p: string) =>
      p === "111" ? { ...org("o1", "s"), forwardUrl: "https://a.co/hook" } : org("o2", "s"),
    );
    const body = payload("111", "222");
    await post(body, sign(body, "s"));
    expect(handleStatusEvent).toHaveBeenCalledTimes(2);
    expect(forwardWebhook).not.toHaveBeenCalled();
  });
});
