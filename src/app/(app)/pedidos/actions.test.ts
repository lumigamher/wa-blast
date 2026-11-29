import { describe, expect, it, vi } from "vitest";

const gate = vi.fn();
vi.mock("@/lib/auth/session", () => ({ requireOrg: async () => ({ orgId: "o1", session: {} }) }));
vi.mock("@/lib/billing/access", () => ({ checkModuleGate: (...a: unknown[]) => gate(...a) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/db/client", async () => {
  const { makeTestDb } = await import("@/lib/db/test-db");
  return { db: makeTestDb().db };
});

import { getOrdersBoardData, getOrdersData, setOrderDispatchedAction, updateOrderStatusAction } from "./actions";

describe("acciones de pedidos: módulo agente", () => {
  it("sin el módulo, ninguna acción toca datos", async () => {
    gate.mockResolvedValue(false);
    await expect(getOrdersBoardData()).rejects.toThrow("Tu plan no incluye");
    await expect(getOrdersData({})).rejects.toThrow("Tu plan no incluye");
    expect(await updateOrderStatusAction("x", "confirmado")).toEqual({ error: expect.stringContaining("plan") });
    expect(await setOrderDispatchedAction("x", true)).toEqual({ error: expect.stringContaining("plan") });
    expect(gate).toHaveBeenCalledWith(expect.anything(), "o1", "agente");
  });

  it("con el módulo, el tablero responde", async () => {
    gate.mockResolvedValue(true);
    const d = await getOrdersBoardData();
    expect(d.columns.nuevos).toEqual([]);
    expect(d.todayCount).toBe(0);
  });
});
