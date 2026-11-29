import { describe, expect, it } from "vitest";
import { matchOptOut } from "./match";

const KW = ["STOP", "BAJA", "UNSUBSCRIBE", "CANCELAR"];

describe("matchOptOut", () => {
  it("acepta la palabra sola, con signos o tildes", () => {
    expect(matchOptOut("stop", KW)).toBe(true);
    expect(matchOptOut(" ¡Baja! ", KW)).toBe(true);
    expect(matchOptOut("Cancelar.", KW)).toBe(true);
  });
  it("acepta la palabra con hasta 3 palabras", () => {
    expect(matchOptOut("STOP por favor", KW)).toBe(true);
    expect(matchOptOut("baja ya mismo", KW)).toBe(true);
  });
  it("no da de baja frases normales", () => {
    expect(matchOptOut("quiero cancelar mi pedido", KW)).toBe(false);
    expect(matchOptOut("cancelar mi pedido", KW)).toBe(false);
    expect(matchOptOut("¿cuánto baja el precio?", KW)).toBe(false);
    expect(matchOptOut("no me llegó el stop de la guía", KW)).toBe(false);
    expect(matchOptOut("", KW)).toBe(false);
  });
  it("palabras clave de varias palabras", () => {
    expect(matchOptOut("darme de baja", ["DARME DE BAJA"])).toBe(true);
  });
});
