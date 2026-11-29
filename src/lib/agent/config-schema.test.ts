import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { agentConfigs, organization } from "@/lib/db/schema";
import { updateAgentConfig } from "./admin";
import { saveAgentConfig, getAgentConfig } from "./config";
import { agentConfigInputSchema } from "./config-schema";

async function orgs(db: ReturnType<typeof makeTestDb>["db"]) {
  for (const id of ["o1", "o2"]) await db.insert(organization).values({ id, name: id, slug: id, createdAt: new Date() });
}

describe("AG-1: un orgId dentro del patch no toca otra org", () => {
  it("saveAgentConfig ignora el orgId del patch (insert y update)", async () => {
    const { db } = makeTestDb();
    await orgs(db);
    await saveAgentConfig(db, "o1", { name: "Mia", orgId: "o2" } as never);
    await saveAgentConfig(db, "o1", { name: "Mia 2", orgId: "o2" } as never);
    expect(await db.select().from(agentConfigs)).toHaveLength(1);
    expect((await getAgentConfig(db, "o1")).name).toBe("Mia 2");
    expect((await getAgentConfig(db, "o2")).name).toBe("Asistente"); // defaults: o2 no se tocó
  });

  it("updateAgentConfig descarta campos fuera de la lista blanca", async () => {
    const { db } = makeTestDb();
    await orgs(db);
    await updateAgentConfig(db, "o1", { name: "A", orgId: "o2", maxStepsPerTurn: 999, businessHoursJson: "x" } as never);
    const cfg = await getAgentConfig(db, "o1");
    expect(cfg.maxStepsPerTurn).toBe(5);
    expect(cfg.businessHoursJson).toBeNull();
    expect((await db.select().from(agentConfigs)).map((r) => r.orgId)).toEqual(["o1"]);
  });

  it("tope mensual: 0, vacío o no entero = sin tope; entero >= 1 se guarda", async () => {
    const { db } = makeTestDb();
    await orgs(db);
    await updateAgentConfig(db, "o1", { monthlyCostCapCop: 50000 });
    expect((await getAgentConfig(db, "o1")).monthlyCostCapCop).toBe(50000);
    await updateAgentConfig(db, "o1", { monthlyCostCapCop: 0 });
    expect((await getAgentConfig(db, "o1")).monthlyCostCapCop).toBeNull();
    await updateAgentConfig(db, "o1", { monthlyCostCapCop: 1.5 });
    expect((await getAgentConfig(db, "o1")).monthlyCostCapCop).toBeNull();
  });
});

describe("agentConfigInputSchema", () => {
  it("quita campos desconocidos (orgId)", () => {
    const r = agentConfigInputSchema.parse({ name: "Ok", orgId: "o2", advancedMode: true });
    expect(r).toEqual({ name: "Ok" });
  });
  it("valida rangos", () => {
    expect(agentConfigInputSchema.safeParse({ name: "x".repeat(81) }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ temperature: 2 }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ provider: "google" }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ systemPrompt: "x".repeat(20_001) }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ enabled: "si" }).success).toBe(false);
  });
  it("monthlyCostCapCop: null/0 -> null, entero >=1 ok, negativo o decimal falla", () => {
    expect(agentConfigInputSchema.parse({ monthlyCostCapCop: 0 }).monthlyCostCapCop).toBeNull();
    expect(agentConfigInputSchema.parse({ monthlyCostCapCop: null }).monthlyCostCapCop).toBeNull();
    expect(agentConfigInputSchema.parse({ monthlyCostCapCop: 1000 }).monthlyCostCapCop).toBe(1000);
    expect(agentConfigInputSchema.safeParse({ monthlyCostCapCop: -5 }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ monthlyCostCapCop: 2.5 }).success).toBe(false);
  });
});
