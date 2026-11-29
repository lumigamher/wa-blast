import { beforeEach, describe, expect, it, vi } from "vitest";

const requireOrgAdmin = vi.fn();
vi.mock("@/lib/auth/session", () => ({ requireOrgAdmin: () => requireOrgAdmin() }));
vi.mock("next/navigation", () => ({
  redirect: (u: string) => {
    throw new Error(`REDIRECT:${u}`);
  },
}));
const createCheckout = vi.fn();
vi.mock("@/lib/billing/efipay", () => ({
  efipayCredsFromEnv: () => ({ apiToken: "t", officeId: "1", baseUrl: "https://x" }),
  createCheckout: (...a: unknown[]) => createCheckout(...a),
}));
vi.mock("@/lib/billing/config", () => ({ getPlanPriceCop: async () => 70997 }));
vi.mock("@/lib/db/client", async () => {
  const { makeTestDb } = await import("@/lib/db/test-db");
  return { db: makeTestDb().db };
});

import { startCheckoutAction, upgradeAction } from "./actions";

beforeEach(() => {
  requireOrgAdmin.mockReset();
  createCheckout.mockReset();
});

describe("facturación: solo dueño o admin", () => {
  it("un miembro sin rol de admin no inicia checkout ni mejora el plan", async () => {
    requireOrgAdmin.mockResolvedValue({ ok: false, error: "Solo el dueño o un administrador de la cuenta puede hacer esto." });
    expect(await startCheckoutAction("pro")).toEqual({ error: expect.stringContaining("administrador") });
    expect(await upgradeAction("premium")).toEqual({ error: expect.stringContaining("administrador") });
    expect(createCheckout).not.toHaveBeenCalled();
  });

  it("un plan inválido devuelve error, no cae a esencial", async () => {
    requireOrgAdmin.mockResolvedValue({ ok: true, orgId: "o1", role: "owner", session: {} });
    expect(await startCheckoutAction("platino")).toEqual({ error: "Plan inválido" });
    expect(await startCheckoutAction(undefined)).toEqual({ error: "Plan inválido" });
    expect(createCheckout).not.toHaveBeenCalled();
  });
});
