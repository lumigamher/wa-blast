import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { mediaAssets, organization } from "@/lib/db/schema";
import { validateCarouselInput } from "./template-carousel-schema";

const card = (assetId: string) => ({
  headerFormat: "IMAGE" as const,
  handle: "h",
  assetId,
  body: "Hola",
  bodyExample: "",
  buttons: [{ type: "URL" as const, text: "Ver", url: "https://x.co" }],
});
const base = { name: "mi_carrusel", language: "es", category: "MARKETING", body: "Hola", bodyExample: "" };

describe("createCarouselTemplate: validación (CA-21)", () => {
  it("rechaza nombre inválido, URL mala y assets de otra org", async () => {
    const { db } = makeTestDb();
    const now = new Date();
    await db.insert(organization).values([{ id: "o", name: "O", createdAt: now }, { id: "p", name: "P", createdAt: now }]);
    await db.insert(mediaAssets).values([
      { id: "a1", orgId: "o", kind: "image", mime: "image/png", path: "/x", bytes: 1, createdAt: now },
      { id: "a2", orgId: "o", kind: "image", mime: "image/png", path: "/x", bytes: 1, createdAt: now },
      { id: "z1", orgId: "p", kind: "image", mime: "image/png", path: "/x", bytes: 1, createdAt: now },
    ] as never);
    expect((await validateCarouselInput(db, "o", { ...base, name: "Mi Carrusel", cards: [card("a1"), card("a2")] })).ok).toBe(false);
    const badUrl = { ...card("a1"), buttons: [{ type: "URL", text: "Ver", url: "no-es-url" }] };
    expect((await validateCarouselInput(db, "o", { ...base, cards: [badUrl, card("a2")] })).ok).toBe(false);
    const ajeno = await validateCarouselInput(db, "o", { ...base, cards: [card("a1"), card("z1")] });
    expect(ajeno.ok).toBe(false);
    expect((await validateCarouselInput(db, "o", { ...base, cards: [card("a1"), card("a2")] })).ok).toBe(true);
  });
});
