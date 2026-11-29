import { describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { organization, productImages, productVariants, products } from "@/lib/db/schema";

const h = vi.hoisted(() => ({ db: null as unknown, gate: true }));
vi.mock("@/lib/db/client", () => ({ get db() { return h.db; } }));
vi.mock("@/lib/auth/session", () => ({ requireOrg: async () => ({ orgId: "o1", session: {} }) }));
vi.mock("@/lib/billing/access", () => ({ checkModuleGate: async () => h.gate }));
vi.mock("@/lib/media/store", () => ({ saveMediaAsset: async () => ({ id: "asset1" }) }));

import { POST } from "./route";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

async function montar() {
  const { db } = makeTestDb();
  h.db = db;
  h.gate = true;
  const now = new Date();
  await db.insert(organization).values([
    { id: "o1", name: "o1", slug: "o1", createdAt: now },
    { id: "o2", name: "o2", slug: "o2", createdAt: now },
  ]);
  await db.insert(products).values([
    { id: "pr1", orgId: "o1", name: "A", createdAt: now },
    { id: "pr2", orgId: "o1", name: "B", createdAt: now },
  ]);
  await db.insert(productVariants).values({ id: "v-otro", productId: "pr2", orgId: "o1", label: "x", createdAt: now });
  return db;
}
const subir = (bytes: Uint8Array, type: string, extra: Record<string, string> = {}) => {
  const f = new FormData();
  f.set("file", new File([bytes as BlobPart], "x", { type }));
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return POST(new Request("http://x", { method: "POST", body: f }), { params: Promise.resolve({ id: "pr1" }) });
};

describe("POST /api/products/[id]/images", () => {
  it("acepta un PNG real", async () => {
    const db = await montar();
    expect((await subir(PNG, "image/png")).status).toBe(200);
    expect(await db.select().from(productImages)).toHaveLength(1);
  });
  it("rechaza lo que no es jpeg/png/webp aunque declare image/png", async () => {
    const db = await montar();
    expect((await subir(EXE, "image/png")).status).toBe(415);
    expect(await db.select().from(productImages)).toHaveLength(0);
  });
  it("rechaza una variante de otro producto", async () => {
    const db = await montar();
    expect((await subir(PNG, "image/png", { variantId: "v-otro" })).status).toBe(400);
    expect(await db.select().from(productImages)).toHaveLength(0);
  });
  it("sin el módulo agente responde 403", async () => {
    await montar();
    h.gate = false;
    expect((await subir(PNG, "image/png")).status).toBe(403);
  });
});
