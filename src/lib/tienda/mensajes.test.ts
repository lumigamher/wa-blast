import { describe, expect, it } from "vitest";
import type { BolsaMedusa } from "./medusa-store";
import {
  cop,
  horaColombia,
  textoDespachado,
  textoOpcionesEnvio,
  textoPagoRecibido,
  textoResumen,
} from "./mensajes";

describe("mensajes deterministas", () => {
  it("cop formatea pesos con punto de miles", () => {
    expect(cop(39900)).toBe("$39.900");
    expect(cop(77700)).toBe("$77.700");
  });

  it("horaColombia usa zona Bogotá y espacios normales", () => {
    expect(horaColombia(new Date("2026-11-28T20:45:00Z"))).toBe("3:45 p. m.");
  });

  it("textoOpcionesEnvio numera opciones y muestra días", () => {
    expect(
      textoOpcionesEnvio([
        { clave: "fija", nombre: "Envío local", precio: 8000, dias: null },
        { clave: "t:Interrapidísimo", nombre: "Interrapidísimo", precio: 12000, dias: 2 },
      ]),
    ).toBe(
      "¿Cómo te lo enviamos?\n1. Envío local: $8.000\n2. Interrapidísimo: $12.000 (2 días)\n\nRespóndeme con el número.",
    );
  });

  const bolsa: BolsaMedusa = {
    id: "cart_1",
    total: 77700,
    shipping_total: 12000,
    email: null,
    items: [
      { variant_id: "v1", title: "Cargador Xiaomi 20W USB-C", quantity: 1, unit_price: 39900 },
      { variant_id: "v2", title: "Cable USB-C 1 m", quantity: 2, unit_price: 12900 },
    ],
    metadata: null,
  };

  it("textoResumen arma el resumen con total y link", () => {
    const link = { url: "https://pago.test/x", vence: new Date("2026-11-28T20:45:00Z"), monto: 77700 };
    expect(textoResumen(bolsa, "Interrapidísimo", link)).toBe(
      "Tu pedido en luladev:\n• 1 × Cargador Xiaomi 20W USB-C · $39.900\n• 2 × Cable USB-C 1 m · $25.800\nEnvío (Interrapidísimo): $12.000\n*Total: $77.700*\n\nPaga aquí: https://pago.test/x\nEl link sirve hasta las 3:45 p. m.",
    );
  });

  it("textoResumen agrega la variante al nombre", () => {
    const b = { ...bolsa, items: [{ ...bolsa.items[0], variant_title: "Negro" }] };
    const link = { url: "u", vence: new Date("2026-11-28T20:45:00Z"), monto: 1 };
    expect(textoResumen(b, "X", link)).toContain("• 1 × Cargador Xiaomi 20W USB-C · Negro · $39.900");
  });

  it("textoPagoRecibido", () => {
    expect(textoPagoRecibido("Laura", 77700, 1234)).toBe(
      "Recibimos tu pago de $77.700, Laura. Tu pedido en luladev es el #1234 y ya lo estamos alistando.",
    );
  });

  it("textoDespachado nombra la transportadora y la guía", () => {
    const guia = { numero: "240012345678", url: null, transportadora: "Interrapidísimo" };
    expect(textoDespachado(1234, guia)).toBe("Tu pedido #1234 ya salió con Interrapidísimo. Guía: 240012345678.");
  });

  it("textoDespachado con link agrega dónde seguirlo y sin transportadora no la nombra", () => {
    expect(textoDespachado(1234, { numero: "240012345678", url: "https://rastreo.co/240012345678" })).toBe(
      "Tu pedido #1234 ya salió. Guía: 240012345678.\nSíguelo aquí: https://rastreo.co/240012345678",
    );
  });
});
