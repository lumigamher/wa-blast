import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/db/test-db";
import { contacts, optoutRegistry, organization } from "@/lib/db/schema";
import { deleteContact, createContact } from "@/lib/contacts/mutations";
import { upsertContacts } from "@/lib/contacts/upsert";
import { clearOptout, findOptedOut, isOptedOut, recordOptout } from "./registry";

async function setup() {
  const { db } = makeTestDb();
  await db.insert(organization).values({ id: "o", name: "O", createdAt: new Date() });
  return db;
}

describe("registro de bajas", () => {
  it("recordOptout es idempotente y clearOptout lo quita", async () => {
    const db = await setup();
    await recordOptout(db, "o", { phone: "+573001112233" });
    await recordOptout(db, "o", { phone: "+573001112233", bsuid: "US.1" });
    const rows = await db.select().from(optoutRegistry);
    expect(rows).toHaveLength(1);
    expect(rows[0].bsuid).toBe("US.1");
    expect(await isOptedOut(db, "o", { bsuid: "US.1" })).toBe(true);
    await clearOptout(db, "o", { phone: "+573001112233" });
    expect(await isOptedOut(db, "o", { phone: "+573001112233" })).toBe(false);
  });

  it("isOptedOut cubre bajas viejas que solo están en contacts, y no cruza orgs", async () => {
    const db = await setup();
    await db.insert(organization).values({ id: "o2", name: "O2", createdAt: new Date() });
    const now = new Date();
    await db.insert(contacts).values({ id: "c", orgId: "o", phone: "+573001112233", optOutAt: now, createdAt: now, updatedAt: now });
    expect(await isOptedOut(db, "o", { phone: "+573001112233" })).toBe(true);
    expect(await isOptedOut(db, "o2", { phone: "+573001112233" })).toBe(false);
    const f = await findOptedOut(db, "o", { phones: ["+573001112233", "+573000000000"] });
    expect([...f.phones]).toEqual(["+573001112233"]);
  });

  it("borrar el contacto conserva la baja y reimportar lo deja dado de baja", async () => {
    const db = await setup();
    const now = new Date();
    await db.insert(contacts).values({ id: "c", orgId: "o", phone: "+573001112233", optOutAt: now, createdAt: now, updatedAt: now });
    await deleteContact(db, "o", "c");
    expect(await db.select().from(contacts)).toHaveLength(0);
    expect(await isOptedOut(db, "o", { phone: "+573001112233" })).toBe(true);

    const r = await upsertContacts(db, "o", [{ phone: "+573001112233", name: "Ana" }]);
    expect(r.inserted).toBe(1);
    expect(r.restoredOptOuts).toBe(1);
    const [c] = await db.select().from(contacts).where(and(eq(contacts.orgId, "o")));
    expect(c.optOutAt).not.toBeNull();

    // crear a mano también nace dado de baja
    await deleteContact(db, "o", c.id);
    const created = await createContact(db, "o", "CO", { phone: "3001112233" });
    expect(created.ok).toBe(true);
    const [c2] = await db.select().from(contacts);
    expect(c2.optOutAt).not.toBeNull();
  });
});
