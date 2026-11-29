import { describe, expect, test } from "vitest";
import { matchOptOut } from "@/lib/optout/match";

describe("matchOptOut", () => {
  const kw = ["STOP", "BAJA", "UNSUBSCRIBE"];
  test("exact match, case insensitive", () => {
    expect(matchOptOut("stop", kw)).toBe(true);
    expect(matchOptOut("  BAJA  ", kw)).toBe(true);
  });
  test("word boundary (STOPARD is not a match)", () => {
    expect(matchOptOut("stopard", kw)).toBe(false);
  });
  test("frase corta con la palabra (hasta 3 palabras)", () => {
    expect(matchOptOut("unsubscribe por favor", kw)).toBe(true);
  });
  test("frase larga que solo menciona la palabra no da de baja", () => {
    expect(matchOptOut("quiero unsubscribe por favor", kw)).toBe(false);
  });
  test("no match", () => {
    expect(matchOptOut("hola, cómo están?", kw)).toBe(false);
  });
});
