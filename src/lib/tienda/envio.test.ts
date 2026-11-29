import { describe, expect, it } from "vitest";
import { elegirEnvios, type OpcionEnvio } from "./envio";

const op = (o: Partial<OpcionEnvio> & { id: string }): OpcionEnvio => ({
  nombre: o.id,
  precio: 0,
  codigo: "pais",
  ciudadOrigen: null,
  perfil: "p1",
  ...o,
});

describe("elegirEnvios", () => {
  const opciones = [
    op({ id: "local", codigo: "ciudad", precio: 8000, ciudadOrigen: "Bogotá" }),
    op({ id: "nacional", codigo: "pais", precio: 15000 }),
  ];

  it("usa la tarifa local por ciudad, también con «Bogotá, D.C.»", () => {
    expect(elegirEnvios(opciones, ["p1"], "Bogotá, D.C.")?.[0]?.id).toBe("local");
    expect(elegirEnvios(opciones, ["p1"], "bogota")?.[0]?.id).toBe("local");
  });

  it("usa la tarifa nacional fuera de la ciudad de despacho", () => {
    expect(elegirEnvios(opciones, ["p1"], "Medellín")?.[0]?.id).toBe("nacional");
  });

  it("devuelve null si un perfil no tiene tarifa", () => {
    expect(elegirEnvios(opciones, ["p1", "p2"], "Medellín")).toBeNull();
  });
});
