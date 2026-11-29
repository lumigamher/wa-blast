import { describe, expect, it } from "vitest";
import { direccionDeTienda, enlaceMedusa, envioDeTienda } from "./detalle";

describe("envioDeTienda", () => {
  it("lee el nombre y el precio de la opción elegida y la guía", () => {
    const json = JSON.stringify({
      opciones: [
        { clave: "fija", nombre: "Envío Bucaramanga" },
        { clave: "t:interrapidisimo", nombre: "interrapidisimo" },
      ],
      clave: "t:interrapidisimo",
      nombre: "interrapidisimo",
      precio: 12000,
      guia: { numero: "240012345678", url: "https://rastreo/x", transportadora: "Interrapidísimo" },
    });
    expect(envioDeTienda(json)).toEqual({
      carrier: "interrapidisimo",
      priceCop: 12000,
      deliveryDays: null,
      guia: { numero: "240012345678", url: "https://rastreo/x", transportadora: "Interrapidísimo" },
    });
  });

  it("con solo las opciones mostradas no inventa un envío", () => {
    expect(envioDeTienda(JSON.stringify({ opciones: [{ clave: "fija", nombre: "Envío" }] }))).toBeNull();
    expect(envioDeTienda(null)).toBeNull();
    expect(envioDeTienda("{roto")).toBeNull();
  });

  it("una guía sin número no se muestra y un link que no es web se descarta", () => {
    const sinNumero = envioDeTienda(JSON.stringify({ nombre: "Envío", precio: 8000, guia: { numero: "" } }));
    expect(sinNumero?.guia).toBeNull();
    const raro = envioDeTienda(JSON.stringify({ nombre: "Envío", precio: 8000, guia: { numero: "1", url: "javascript:alert(1)" } }));
    expect(raro?.guia).toEqual({ numero: "1", url: null, transportadora: null });
  });
});

describe("direccionDeTienda", () => {
  it("pasa linea1, linea2 y nombre a la forma del panel", () => {
    const json = JSON.stringify({
      linea1: "Cra 27 # 45-10",
      linea2: "Apto 301",
      ciudad: "Bucaramanga",
      departamento: "Santander",
      nombre: "Laura Gómez",
      correo: "laura@correo.co",
      huella: "abc",
    });
    expect(direccionDeTienda(json)).toEqual({
      destinatario: "Laura Gómez",
      direccion: "Cra 27 # 45-10",
      indicaciones: "Apto 301",
      ciudad: "Bucaramanga",
      departamento: "Santander",
    });
  });

  it("JSON dañado o vacío da null", () => {
    expect(direccionDeTienda(null)).toBeNull();
    expect(direccionDeTienda("x")).toBeNull();
  });
});

describe("enlaceMedusa", () => {
  it("solo deja pasar enlaces http(s)", () => {
    expect(enlaceMedusa("https://admin.luladev.com/app/orders/order_1")).toBe("https://admin.luladev.com/app/orders/order_1");
    expect(enlaceMedusa("javascript:alert(1)")).toBeNull();
    expect(enlaceMedusa(null)).toBeNull();
    expect(enlaceMedusa("no es url")).toBeNull();
  });
});
