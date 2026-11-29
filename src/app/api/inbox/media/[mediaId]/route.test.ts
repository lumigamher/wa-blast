import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const path = join(mkdtempSync(join(tmpdir(), "media-route-")), "a.mp4");
writeFileSync(path, Buffer.from("0123456789"));
const ensure = vi.fn(async () => null);

vi.mock("@/lib/auth/session", () => ({ requireOrg: async () => ({ orgId: "o1" }) }));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/org/settings", () => ({ getOrgSettings: async () => ({ metaAccessToken: "t" }) }));
vi.mock("@/lib/media/inbound", () => ({ ensureInboundMedia: (...a: unknown[]) => ensure(...(a as [])) }));
vi.mock("@/lib/media/store", () => ({
  getMediaAsset: async (_db: unknown, id: string) => (id === "media_ok" ? { id, orgId: "o1", path, mime: "video/mp4" } : null),
}));

import { GET } from "./route";

const call = (id: string, range?: string) =>
  GET(new Request("http://x/api", { headers: range ? { range } : {} }), { params: Promise.resolve({ mediaId: id }) });

describe("GET /api/inbox/media/[mediaId]", () => {
  it("mediaId inválido: 404 sin tocar Graph", async () => {
    for (const bad of ["abc", "../../me", "123", "1234567890/../x"]) {
      expect((await call(bad)).status).toBe(404);
    }
    expect(ensure).not.toHaveBeenCalled();
  });

  it("mediaId numérico válido llega a ensureInboundMedia", async () => {
    expect((await call("1234567890")).status).toBe(404);
    expect(ensure).toHaveBeenCalledOnce();
  });

  it("asset local con Range: 206", async () => {
    const r = await call("media_ok", "bytes=0-3");
    expect(r.status).toBe(206);
    expect(r.headers.get("content-range")).toBe("bytes 0-3/10");
    expect(await r.text()).toBe("0123");
  });
});
