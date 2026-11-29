import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const run = vi.fn(async () => {});
vi.mock("@/lib/auth/session", () => ({
  requireOrg: async () => ({ orgId: "o1", session: { user: { id: "u1" } } }),
}));
vi.mock("@/lib/billing/gate", () => ({ checkSubscriptionGate: async () => ({ ok: true }) }));
vi.mock("@/lib/campaigns/worker", () => ({ getWorker: () => ({ runCampaign: run }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/db/client", async () => {
  const { makeTestDb } = await import("@/lib/db/test-db");
  return { db: makeTestDb().db };
});

import { db } from "@/lib/db/client";
import {
  campaignRecipients,
  campaigns,
  contacts,
  optoutRegistry,
  organization,
  organizationSettings,
  user,
} from "@/lib/db/schema";
import { createCampaignAction, previewAudienceAction } from "./actions";

const now = new Date();
const base = {
  name: "Promo",
  templateName: "promo",
  templateLanguage: "es",
  templateType: "standard" as const,
};

async function recipientsOf(campaignId: string) {
  return db.select().from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaignId));
}

beforeEach(async () => {
  run.mockClear();
  await db.delete(campaigns);
  await db.delete(contacts);
  await db.delete(optoutRegistry);
  if ((await db.select().from(organization)).length === 0) {
    await db.insert(organization).values({ id: "o1", name: "O", createdAt: now });
    await db.insert(organizationSettings).values({ orgId: "o1", defaultCountry: "CO", updatedAt: now });
    await db.insert(user).values({ id: "u1", email: "u@x.co", emailVerified: true, createdAt: now, updatedAt: now });
  }
});

describe("CA-1: variables por defecto en tags/contactos", () => {
  it("aplica defaultParams a cada contacto y usa el nombre donde se pide", async () => {
    await db.insert(contacts).values([
      { id: "c1", orgId: "o1", phone: "+573001112233", name: "Ana", createdAt: now, updatedAt: now },
      { id: "c2", orgId: "o1", phone: "+573004445566", name: null, createdAt: now, updatedAt: now },
    ]);
    const r = await createCampaignAction({
      ...base,
      source: "contacts",
      contactIds: ["c1", "c2"],
      defaultParams: { "1": "amigo", "2": "20%" },
      nameVars: ["1"],
      requiredVarKeys: ["1", "2"],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rows = await recipientsOf(r.campaignId);
    expect(JSON.parse(rows.find((x) => x.contactId === "c1")!.params)).toEqual({ "1": "Ana", "2": "20%" });
    expect(JSON.parse(rows.find((x) => x.contactId === "c2")!.params)).toEqual({ "1": "amigo", "2": "20%" });
  });

  it("rechaza si falta el valor de una variable", async () => {
    await db.insert(contacts).values({ id: "c1", orgId: "o1", phone: "+573001112233", createdAt: now, updatedAt: now });
    const r = await createCampaignAction({
      ...base,
      source: "contacts",
      contactIds: ["c1"],
      defaultParams: { "1": "x" },
      requiredVarKeys: ["1", "2"],
    });
    expect(r).toEqual({ ok: false, error: "Falta el valor de {{2}}" });
    expect(await db.select().from(campaigns)).toHaveLength(0);
  });

  it("variable que usa el nombre, sin respaldo y contacto sin nombre: queda fuera", async () => {
    await db.insert(contacts).values([
      { id: "c1", orgId: "o1", phone: "+573001112233", name: "Ana", createdAt: now, updatedAt: now },
      { id: "c2", orgId: "o1", phone: "+573004445566", createdAt: now, updatedAt: now },
    ]);
    const r = await createCampaignAction({
      ...base,
      source: "tags",
      tagIds: [],
    });
    expect(r.ok).toBe(false); // sin tags
    const r2 = await createCampaignAction({
      ...base,
      source: "contacts",
      contactIds: ["c1", "c2"],
      nameVars: ["1"],
      requiredVarKeys: ["1"],
    });
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.sinValor).toBe(1);
      expect(await recipientsOf(r2.campaignId)).toHaveLength(1);
    }
  });
});

describe("CA-2: Excel normalizado, deduplicado y con bajas", () => {
  it("normaliza a E.164, descarta inválidos y duplicados, y respeta el registro de bajas", async () => {
    await db.insert(optoutRegistry).values({ orgId: "o1", phone: "+573009998877", createdAt: now });
    const rows = [
      { phone: "300 111 2233", name: "A", params: { "1": "x" } },
      { phone: "+57 300-111-2233", name: "A2", params: { "1": "x" } }, // duplicado
      { phone: "123", name: "mal", params: { "1": "x" } }, // inválido
      { phone: "3009998877", name: "baja", params: { "1": "x" } }, // en el registro
    ];
    const r = await createCampaignAction({
      ...base,
      source: "adhoc",
      adhocRows: rows,
      requiredVarKeys: ["1"],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.invalidPhones).toBe(1);
    expect(r.duplicados).toBe(1);
    expect(r.bajas).toBe(1);
    const recs = await recipientsOf(r.campaignId);
    expect(recs.map((x) => x.phone)).toEqual(["+573001112233"]);
  });

  it("previewAudienceAction cuenta quiénes quedan fuera", async () => {
    await db.insert(optoutRegistry).values({ orgId: "o1", phone: "+573009998877", createdAt: now });
    const p = await previewAudienceAction({
      ...base,
      source: "adhoc",
      adhocRows: [
        { phone: "3001112233", params: {} },
        { phone: "3009998877", params: {} },
        { phone: "xx", params: {} },
      ],
    });
    expect(p).toEqual({ ok: true, willSend: 1, excluded: 2 });
  });
});

describe("CA-9: bajas en registro excluyen contactos de tags/contactos", () => {
  it("un contacto cuyo teléfono está en el registro no recibe", async () => {
    await db.insert(contacts).values({ id: "c1", orgId: "o1", phone: "+573001112233", createdAt: now, updatedAt: now });
    await db.insert(optoutRegistry).values({ orgId: "o1", phone: "+573001112233", createdAt: now });
    const r = await createCampaignAction({ ...base, source: "contacts", contactIds: ["c1"] });
    expect(r.ok).toBe(false);
  });
});

describe("CA-25: duplicado reciente con teléfonos normalizados", () => {
  it("detecta reenvío aunque el formato difiera", async () => {
    const first = await createCampaignAction({
      ...base,
      source: "adhoc",
      adhocRows: [{ phone: "3001112233", params: {} }],
    });
    expect(first.ok).toBe(true);
    const second = await createCampaignAction({
      ...base,
      source: "adhoc",
      adhocRows: [{ phone: "+57 300 111 2233", params: {} }],
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.duplicate).toBe(true);
  });
});
