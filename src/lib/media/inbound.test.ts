import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { organization } from "@/lib/db/schema";
import { MAX_INBOUND_MEDIA_BYTES, ensureInboundMedia } from "./inbound";

const saveMediaAsset = vi.fn(async (_db: unknown, i: { bytes: ArrayBuffer }) => ({ id: "media_x", bytes: i.bytes.byteLength }));
vi.mock("@/lib/media/store", () => ({ saveMediaAsset: (...a: [unknown, { bytes: ArrayBuffer }]) => saveMediaAsset(...a) }));

async function setup() {
  const { db } = makeTestDb();
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  return db;
}
const p = (extra = {}) => ({ orgId: "o1", metaMediaId: "12345", accessToken: "t", directUrl: "https://lookaside.example/x", mime: "image/jpeg", ...extra });

afterEach(() => {
  vi.restoreAllMocks();
  saveMediaAsset.mockClear();
});

describe("ensureInboundMedia", () => {
  it("descarga y guarda un archivo normal", async () => {
    const db = await setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array(100)));
    expect(await ensureInboundMedia(db, p())).toBe("media_x");
    expect(saveMediaAsset).toHaveBeenCalledOnce();
  });

  it("rechaza por content-length sobre el tope sin leer el cuerpo", async () => {
    const db = await setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array(10), { headers: { "content-length": String(MAX_INBOUND_MEDIA_BYTES + 1) } }),
    );
    expect(await ensureInboundMedia(db, p({ directUrl: null }))).toBeNull();
    expect(saveMediaAsset).not.toHaveBeenCalled();
  });

  it("corta por bytes leídos aunque no haya content-length", async () => {
    const db = await setup();
    const big = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(8 * 1024 * 1024));
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(big));
    expect(await ensureInboundMedia(db, p())).toBeNull();
    expect(saveMediaAsset).not.toHaveBeenCalled();
  });

  it("un timeout o fallo de red falla suave", async () => {
    const db = await setup();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(Object.assign(new Error("t"), { name: "TimeoutError" }));
    expect(await ensureInboundMedia(db, p())).toBeNull();
  });
});
