import { describe, expect, it } from "vitest";
import { colorParecido, quitarColores } from "./colores";

describe("colorParecido", () => {
  it("traduce nombres comerciales a colores comunes", () => {
    expect(colorParecido("Glaciar")).toBe("azul muy claro, celeste");
    expect(colorParecido("Borgoña")).toBe("vino tinto, rojo oscuro, morado rojizo");
    expect(colorParecido("Plata")).toBe("gris claro, plateado");
    expect(colorParecido("Lavanda")).toBe("lila, morado claro");
    expect(colorParecido("AJAZZ gris y amarillo")).toBe("amarillo");
  });
  it("null si no hay ningún color reconocible", () => {
    expect(colorParecido("Única")).toBeNull();
    expect(colorParecido("256 GB")).toBeNull();
  });
});

describe("quitarColores", () => {
  it("deja el producto sin los colores que escribe el cliente", () => {
    expect(quitarColores("iPhone 18 Pro Max lila")).toBe("iPhone 18 Pro Max");
    expect(quitarColores("audífonos color azul")).toBe("audífonos");
    expect(quitarColores("teclado mecánico")).toBe("teclado mecánico");
    expect(quitarColores("azul")).toBe("");
  });
});
