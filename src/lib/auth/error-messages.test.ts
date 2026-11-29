import { describe, expect, it } from "vitest";
import { authErrorMessage } from "./error-messages";

describe("authErrorMessage", () => {
  it("traduce códigos conocidos", () => {
    expect(authErrorMessage({ code: "INVALID_EMAIL_OR_PASSWORD" }, "x")).toBe("Correo o contraseña incorrectos.");
    expect(authErrorMessage({ code: "EMAIL_NOT_VERIFIED" }, "x")).toContain("aún no está verificado");
  });
  it("429 y desconocidos caen a mensajes en español, sin filtrar inglés", () => {
    expect(authErrorMessage({ status: 429, message: "Too many requests" }, "x")).toContain("Demasiados intentos");
    expect(authErrorMessage({ code: "ALGO_RARO", message: "Weird english" }, "No se pudo")).toBe("No se pudo");
    expect(authErrorMessage(null, "No se pudo")).toBe("No se pudo");
  });
});
