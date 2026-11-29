import { describe, expect, it } from "vitest";
import { callStatusLabel, dayLabel, filterHref } from "./_helpers";

describe("dayLabel (hora de Bogotá)", () => {
  // 2026-11-29 03:00 UTC = 28-nov 22:00 en Bogotá
  const now = new Date("2026-11-29T15:00:00Z"); // 29-nov 10:00 Bogotá
  it("una llamada de las 22:00 de Bogotá del 28 (03:00 UTC del 29) es 'Ayer', no 'Hoy'", () => {
    expect(dayLabel(new Date("2026-11-29T03:00:00Z"), now)).toBe("Ayer");
  });
  it("hoy y fechas viejas", () => {
    expect(dayLabel(new Date("2026-11-29T14:00:00Z"), now)).toBe("Hoy");
    expect(dayLabel(new Date("2026-11-20T14:00:00Z"), now)).toContain("2026");
  });
});

describe("callStatusLabel", () => {
  it("En curso para ringing/connected", () => {
    expect(callStatusLabel({ status: "ringing", direction: "in" })).toBe("En curso");
    expect(callStatusLabel({ status: "connected", direction: "out" })).toBe("En curso");
  });
  it("No contestó para saliente perdida; Perdida para entrante", () => {
    expect(callStatusLabel({ status: "missed", direction: "out" })).toBe("No contestó");
    expect(callStatusLabel({ status: "rejected", direction: "out" })).toBe("No contestó");
    expect(callStatusLabel({ status: "missed", direction: "in" })).toBe("Perdida");
  });
  it("completadas", () => {
    expect(callStatusLabel({ status: "completed", direction: "out" })).toBe("Saliente");
    expect(callStatusLabel({ status: "completed", direction: "in" })).toBe("Contestada");
  });
});

describe("filterHref", () => {
  it("conserva q y direction al cambiar el estado", () => {
    expect(filterHref({ direction: "in", q: "ana" }, { status: "missed" })).toBe("/llamadas?status=missed&direction=in&q=ana");
  });
  it("conserva q y status al cambiar la dirección; 'Todas' limpia filtros pero conserva q", () => {
    expect(filterHref({ status: "missed", q: "ana" }, { direction: "out" })).toBe("/llamadas?status=missed&direction=out&q=ana");
    expect(filterHref({ status: "missed", direction: "in", q: "ana" }, { status: undefined, direction: undefined })).toBe("/llamadas?q=ana");
    expect(filterHref({}, {})).toBe("/llamadas");
  });
});
