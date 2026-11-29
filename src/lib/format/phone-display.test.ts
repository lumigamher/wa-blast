import { describe, expect, it } from "vitest";
import { formatPhoneDisplay } from "./phone-display";

describe("formatPhoneDisplay", () => {
  it("formatea números colombianos", () => {
    expect(formatPhoneDisplay("+573001112233")).toBe("+57 300 111 2233");
  });
  it("devuelve el crudo si no es un teléfono", () => {
    expect(formatPhoneDisplay("abc")).toBe("abc");
    expect(formatPhoneDisplay(null)).toBe("");
  });
});
