import { describe, expect, it } from "vitest";
import { decodificarBase64, errorDeTamano, topeBytes, validarAdjunto } from "./media-limits";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

describe("media-limits", () => {
  it("tope de imagen 5 MB y documento acotado por el envío de 25 MB", () => {
    expect(topeBytes("image")).toBe(5 * 1024 * 1024);
    expect(topeBytes("document")).toBeLessThan(25 * 1024 * 1024);
    expect(errorDeTamano("image", 6 * 1024 * 1024)).toMatch(/máximo es 5 MB/);
    expect(errorDeTamano("video", 10 * 1024 * 1024)).toBeNull();
  });
  it("rechaza mime que no coincide con el tipo o con la firma", () => {
    expect(validarAdjunto({ kind: "image", mime: "image/png", bytes: PNG })).toBeNull();
    expect(validarAdjunto({ kind: "image", mime: "image/png", bytes: JPG })).toMatch(/no corresponde/);
    expect(validarAdjunto({ kind: "audio", mime: "image/png", bytes: PNG })).toMatch(/no coincide/);
  });
  it("base64 inválido devuelve null en vez de lanzar", () => {
    expect(decodificarBase64("%%%no")).toBeNull();
    expect(decodificarBase64("aGk=")).toEqual(new Uint8Array([104, 105]));
  });
});
