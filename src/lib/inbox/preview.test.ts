import { describe, expect, it } from "vitest";
import { previewTexto } from "./preview";

describe("previewTexto", () => {
  it("usa el texto cuando existe", () => {
    expect(previewTexto("*hola*", "text")).toBe("hola");
  });
  it("nombra los mensajes sin texto por su tipo", () => {
    expect(previewTexto(null, "image")).toBe("Foto");
    expect(previewTexto(null, "audio")).toBe("Nota de voz");
    expect(previewTexto("", "sticker")).toBe("Sticker");
    expect(previewTexto(null, "document")).toBe("Documento");
    expect(previewTexto(null, "location")).toBe("Ubicación");
    expect(previewTexto(null, "contacts")).toBe("Contacto");
    expect(previewTexto(null, "video")).toBe("Video");
  });
  it("sin tipo conocido cae al respaldo", () => {
    expect(previewTexto(null, null)).toBe("(sin mensaje)");
  });
});
