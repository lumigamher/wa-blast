import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/db/test-db";
import { contacts, organization } from "@/lib/db/schema";
import { upsertContacts } from "./upsert";

describe("upsertContacts (CA-11)", () => {
  it("reimportar sin columnas de nombre/email no borra lo existente y mezcla customFields", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o", name: "O", createdAt: new Date() });
    await upsertContacts(db, "o", [
      { phone: "+573001112233", name: "Ana", email: "a@x.co", customFields: { ciudad: "Cali" } },
    ]);
    const r = await upsertContacts(db, "o", [{ phone: "+573001112233", customFields: { plan: "pro" } }]);
    expect(r).toMatchObject({ inserted: 0, updated: 1 });
    const [c] = await db.select().from(contacts).where(eq(contacts.phone, "+573001112233"));
    expect(c.name).toBe("Ana");
    expect(c.email).toBe("a@x.co");
    expect(JSON.parse(c.customFields)).toEqual({ ciudad: "Cali", plan: "pro" });
  });

  it("actualiza los campos que sí vienen y procesa miles por lotes", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o", name: "O", createdAt: new Date() });
    const rows = Array.from({ length: 600 }, (_, i) => ({ phone: `+57300${String(1000000 + i)}`, name: `N${i}` }));
    const r1 = await upsertContacts(db, "o", rows);
    expect(r1.inserted).toBe(600);
    const r2 = await upsertContacts(db, "o", rows.map((x) => ({ ...x, name: "Nuevo" })));
    expect(r2.updated).toBe(600);
    const [c] = await db.select().from(contacts).where(eq(contacts.phone, rows[5].phone));
    expect(c.name).toBe("Nuevo");
  });
});
