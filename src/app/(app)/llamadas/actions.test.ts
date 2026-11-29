import { beforeEach, describe, expect, it, vi } from "vitest";

const moduleGate = vi.fn();
const subGate = vi.fn();
const admin = vi.fn();
const placeCall = vi.fn();
const setCalling = vi.fn();

vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/auth/session", () => ({
  requireOrg: async () => ({ orgId: "o1", session: { user: { id: "u1" } } }),
  requireOrgAdmin: () => admin(),
}));
vi.mock("@/lib/billing/access", () => ({ checkModuleGate: (...a: unknown[]) => moduleGate(...a) }));
vi.mock("@/lib/billing/gate", () => ({ checkSubscriptionGate: (...a: unknown[]) => subGate(...a) }));
vi.mock("@/lib/calls/store", () => ({
  getRingingCalls: vi.fn(async () => [{ id: "c1" }]),
  getCallById: vi.fn(),
  markCallConnected: vi.fn(),
  markCallRejected: vi.fn(),
  createOutboundCall: vi.fn(),
  getContactCallPermission: vi.fn(async () => ({ valid: true })),
}));
vi.mock("@/lib/meta/calling", () => ({
  acceptCall: vi.fn(),
  rejectCall: vi.fn(),
  terminateCall: vi.fn(),
  requestCallPermission: vi.fn(),
  placeCall: (...a: unknown[]) => placeCall(...a),
  setCallingSettings: (...a: unknown[]) => setCalling(...a),
}));
vi.mock("@/lib/org/settings", () => ({ getOrgSettings: async () => ({}) }));
vi.mock("@/lib/inbox/store", () => ({ getOrCreateConversation: vi.fn() }));
vi.mock("@/lib/calls/ice", () => ({ buildIceServers: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { placeCallAction, pollRingingCallsAction, requestCallPermissionAction } from "./actions";
import { saveCallingSettingsAction } from "../configuracion/llamadas/actions";

beforeEach(() => {
  vi.clearAllMocks();
  moduleGate.mockResolvedValue(true);
  subGate.mockResolvedValue({ ok: true });
  admin.mockResolvedValue({ ok: true, orgId: "o1", role: "owner" });
});

describe("gates del módulo de llamadas", () => {
  it("pollRingingCallsAction responde vacío y moduleActive:false sin el módulo", async () => {
    moduleGate.mockResolvedValue(false);
    expect(await pollRingingCallsAction()).toEqual({ moduleActive: false, calls: [] });
  });

  it("pollRingingCallsAction devuelve las llamadas con el módulo", async () => {
    const r = await pollRingingCallsAction();
    expect(r.moduleActive).toBe(true);
    expect(r.calls).toHaveLength(1);
  });

  it("placeCallAction sin módulo: error y no llama a Meta", async () => {
    moduleGate.mockResolvedValue(false);
    expect(await placeCallAction("k1", "sdp")).toEqual({ error: expect.stringContaining("plan") });
    expect(placeCall).not.toHaveBeenCalled();
  });

  it("placeCallAction sin suscripción activa: error", async () => {
    subGate.mockResolvedValue({ ok: false, error: "sin suscripción" });
    expect(await placeCallAction("k1", "sdp")).toEqual({ error: "sin suscripción" });
  });

  it("requestCallPermissionAction sin módulo: error", async () => {
    moduleGate.mockResolvedValue(false);
    expect("error" in (await requestCallPermissionAction("k1"))).toBe(true);
  });

  it("saveCallingSettingsAction exige admin", async () => {
    admin.mockResolvedValue({ ok: false, error: "Sin permiso" });
    const r = await saveCallingSettingsAction(new FormData());
    expect(r).toEqual({ ok: false, message: "Sin permiso" });
    expect(setCalling).not.toHaveBeenCalled();
  });

  it("saveCallingSettingsAction exige el módulo", async () => {
    moduleGate.mockResolvedValue(false);
    const r = await saveCallingSettingsAction(new FormData());
    expect(r.ok).toBe(false);
    expect(setCalling).not.toHaveBeenCalled();
  });

  it("saveCallingSettingsAction guarda siendo admin con módulo", async () => {
    setCalling.mockResolvedValue({ ok: true });
    const r = await saveCallingSettingsAction(new FormData());
    expect(r.ok).toBe(true);
  });
});
