import { describe, expect, it } from "vitest";
import { CSV_BOM, csvSafe, toCsv } from "./csv";

describe("csvSafe", () => {
  it("neutraliza fórmulas", () => {
    for (const v of ["=1+1", "+cmd|x", "-2+3", "@SUM(A1)", "\tx", "\rx"]) {
      expect(csvSafe(v).replace(/^"/, "").startsWith("'")).toBe(true);
    }
  });
  it("no toca teléfonos ni texto normal", () => {
    expect(csvSafe("+573001234567")).toBe("+573001234567");
    expect(csvSafe("Ana")).toBe("Ana");
  });
  it("escapa comillas, comas y saltos de línea", () => {
    expect(csvSafe('di "hola", Ana')).toBe('"di ""hola"", Ana"');
    expect(csvSafe("a\r\nb")).toBe("a b");
    expect(csvSafe(null)).toBe("");
  });
  it("toCsv antepone BOM", () => {
    expect(toCsv(["a"], [["=x"]]).startsWith(CSV_BOM + "a\n")).toBe(true);
  });
});
