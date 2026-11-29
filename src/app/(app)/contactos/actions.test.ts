import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

let role = "admin";
vi.mock("@/lib/auth/session", () => ({
  requireOrg: async () => ({ orgId: "o1", session: { user: { id: "u1" } } }),
  requireOrgAdmin: async () =>
    role === "admin" ? { ok: true, orgId: "o1", session: {}, role } : { ok: false, error: "Sin permiso" },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/db/client", async () => {
  const { makeTestDb } = await import("@/lib/db/test-db");
  return { db: makeTestDb().db };
});

import { db } from "@/lib/db/client";
import { contacts, optoutRegistry, organization, organizationSettings } from "@/lib/db/schema";
import { commitImportAction, deleteContactAction, toggleOptOutAction, validateImportAction } from "./actions";

const now = new Date();

describe("acciones de contactos", () => {
  it("toggle de baja escribe y quita del registro (CA-9) y solo de la propia org (CF-26)", async () => {
    await db.insert(organization).values([{ id: "o1", name: "O", createdAt: now }, { id: "o2", name: "P", createdAt: now }]);
    await db.insert(organizationSettings).values({ orgId: "o1", defaultCountry: "CO", updatedAt: now });
    await db.insert(contacts).values([
      { id: "c1", orgId: "o1", phone: "+573001112233", createdAt: now, updatedAt: now },
      { id: "c2", orgId: "o2", phone: "+573004445566", createdAt: now, updatedAt: now },
    ]);
    expect((await toggleOptOutAction("c1")).optedOut).toBe(true);
    expect(await db.select().from(optoutRegistry)).toHaveLength(1);
    expect((await toggleOptOutAction("c2")).ok).toBe(false);
    expect((await toggleOptOutAction("c1")).optedOut).toBe(false);
    expect(await db.select().from(optoutRegistry)).toHaveLength(0);
  });

  it("borrar contacto exige admin (CF-26)", async () => {
    role = "member";
    expect((await deleteContactAction("c1")).ok).toBe(false);
    expect(await db.select().from(contacts).where(eq(contacts.id, "c1"))).toHaveLength(1);
    role = "admin";
    expect((await deleteContactAction("c1")).ok).toBe(true);
  });

  it("importación: valida con conteos y muestra, commit informa creados/actualizados/inválidos/duplicados (CA-11/19)", async () => {
    const rows = [
      { tel: "300 111 2233", nombre: "Ana" },
      { tel: "3001112233", nombre: "Ana otra vez" },
      { tel: "xx", nombre: "mal" },
      { tel: "301 222 3344", nombre: "Beto" },
    ];
    const map = { phoneCol: "tel", nameCol: "nombre", customCols: [] as string[] };
    const prev = await validateImportAction(rows, map);
    expect(prev).toMatchObject({ ok: true, validCount: 2, invalidCount: 1, duplicateCount: 1 });
    const res = await commitImportAction(rows, map);
    expect(res).toMatchObject({ ok: true, inserted: 2, updated: 0, invalid: 1, duplicates: 1 });
    const grande = Array.from({ length: 20001 }, () => ({ tel: "3001112233" }));
    expect((await validateImportAction(grande, { phoneCol: "tel", customCols: [] })).ok).toBe(false);
  });
});
