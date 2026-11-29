import { describe, expect, it } from "vitest";
import { claveDiaBogota, etiquetaDiaBogota, horaBogota } from "./time-bogota";

describe("time-bogota", () => {
  it("convierte UTC a hora de Colombia (UTC-5)", () => {
    expect(claveDiaBogota(new Date("2026-11-29T03:30:00Z"))).toBe("2026-11-28");
    expect(horaBogota(new Date("2026-11-29T15:05:00Z"))).toMatch(/10:05/);
  });
  it("Hoy y Ayer se cuentan en Bogotá", () => {
    const ahora = new Date("2026-11-29T03:30:00Z"); // 28-nov 22:30 en Bogotá
    expect(etiquetaDiaBogota(new Date("2026-11-29T02:00:00Z"), ahora)).toBe("Hoy");
    expect(etiquetaDiaBogota(new Date("2026-11-28T02:00:00Z"), ahora)).toBe("Ayer");
  });
});
