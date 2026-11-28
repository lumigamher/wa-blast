import { describe, expect, it, vi } from "vitest";
import { makeEnviaShipping, resolverDestino, ubicarOrigen } from "./envia";
import type { ShippingQuoteInput } from "./types";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const tarifa = (carrier: string, totalPrice: number, extra: Record<string, unknown> = {}) => ({
  carrier,
  carrierDescription: carrier.toUpperCase(),
  totalPrice,
  currency: "COP",
  deliveryDate: { dateDifference: 3, timeUnit: "days" },
  ...extra,
});

/** Envia de mentira: /locate y una tarifa por transportadora. */
function envia(tarifas: Record<string, Response | (() => Response)>, ubicada = { city: "05001000", name: "MEDELLIN" }) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/locate")) return json(200, ubicada);
    if (u.endsWith("/ship/rate/")) {
      const carrier = JSON.parse(String(init?.body)).shipment.carrier as string;
      const r = tarifas[carrier];
      if (!r) return json(400, { meta: "error", error: { message: "sin cobertura" } });
      return typeof r === "function" ? r() : r.clone();
    }
    return json(404, {});
  });
}

const entrada = (extra: Partial<ShippingQuoteInput> = {}): ShippingQuoteInput => ({
  originCityName: "",
  destinationCityName: "Medellín",
  pkg: { pesoFacturableKg: 0.4, lengthCm: 30, widthCm: 15, heightCm: 6 },
  declaredValueCop: 150000,
  ...extra,
});

const opciones = {
  apiKey: "llave",
  originCityCode: "11001000",
  originState: "DC",
  carriers: ["coordinadora", "servientrega"],
};

describe("resolverDestino", () => {
  it("encuentra la ciudad con o sin tildes y le pone el código de Envia del departamento", () => {
    expect(resolverDestino("Medellín")).toEqual({ ciudad: "Medellín", departamento: "Antioquia", estado: "AN" });
    expect(resolverDestino("  medellin ")).toMatchObject({ ciudad: "Medellín", estado: "AN" });
    expect(resolverDestino("Bogotá")).toMatchObject({ estado: "DC" });
    expect(resolverDestino("cartagena")).toMatchObject({ ciudad: "Cartagena de Indias", estado: "BL" });
  });

  it("si el nombre está en varios departamentos pide cuál, y lo resuelve con el departamento", () => {
    const ambigua = resolverDestino("Barbosa");
    expect(ambigua).toMatchObject({ ambigua: true });
    expect(ambigua && "departamentos" in ambigua ? ambigua.departamentos : []).toEqual(
      expect.arrayContaining(["Antioquia", "Santander"]),
    );
    expect(resolverDestino("Barbosa, Santander")).toMatchObject({ departamento: "Santander", estado: "SN" });
    expect(resolverDestino("Barbosa", "antioquia")).toMatchObject({ departamento: "Antioquia", estado: "AN" });
  });

  it("«Cauca» no se confunde con «Valle del Cauca» ni «Santander» con «Norte de Santander»", () => {
    expect(resolverDestino("Argelia", "Cauca")).toMatchObject({ departamento: "Cauca", estado: "CU" });
    expect(resolverDestino("Argelia, Valle del Cauca")).toMatchObject({ departamento: "Valle del Cauca" });
    expect(resolverDestino("Bolívar", "Cauca")).toMatchObject({ departamento: "Cauca" });
    // Escrito a medias sigue sirviendo.
    expect(resolverDestino("Argelia", "valle")).toMatchObject({ departamento: "Valle del Cauca" });
  });

  it("una ciudad que no existe no se resuelve", () => {
    expect(resolverDestino("Springfield")).toBeNull();
    expect(resolverDestino("")).toBeNull();
  });
});

describe("makeEnviaShipping", () => {
  it("ubica la ciudad, cotiza con cada transportadora y deja la más barata de cada una", async () => {
    const pedir = envia({
      coordinadora: json(200, { meta: "rate", data: [tarifa("coordinadora", 19350), tarifa("coordinadora", 25000)] }),
      servientrega: json(200, {
        meta: "rate",
        data: [tarifa("servientrega", 15550, { deliveryDate: { dateDifference: 1, timeUnit: "day" } })],
      }),
    });
    const quotes = await makeEnviaShipping({ ...opciones, pedir }).quote(entrada());
    expect(quotes).toEqual([
      { carrier: "SERVIENTREGA", service: "Estándar", priceCop: 15600, deliveryDays: 1 },
      { carrier: "COORDINADORA", service: "Estándar", priceCop: 19400, deliveryDays: 3 },
    ]);

    const [locUrl, locInit] = pedir.mock.calls[0]!;
    expect(String(locUrl)).toBe("https://api.envia.com/locate");
    expect(JSON.parse(String(locInit?.body))).toEqual({ city: "Medellín", state: "AN", country: "CO" });

    const rate = pedir.mock.calls.find(([u]) => String(u).endsWith("/ship/rate/"))!;
    expect(new Headers(rate[1]?.headers).get("authorization")).toBe("Bearer llave");
    const cuerpo = JSON.parse(String(rate[1]?.body));
    expect(cuerpo.origin).toMatchObject({ city: "11001000", state: "DC", country: "CO", postalCode: "11001000" });
    expect(cuerpo.destination).toMatchObject({ city: "05001000", state: "AN", postalCode: "05001000" });
    // Envia cobra mínimo 1 kg: se manda así para que la tarifa sea la real.
    expect(cuerpo.packages[0]).toMatchObject({
      weight: 1,
      declaredValue: 150000,
      dimensions: { length: 30, width: 15, height: 6 },
    });
    expect(cuerpo.settings).toEqual({ currency: "COP" });
  });

  it("una transportadora caída no tumba las demás; precios raros o en otra moneda se ignoran", async () => {
    const pedir = envia({
      coordinadora: json(500, {}),
      servientrega: json(200, {
        meta: "rate",
        data: [tarifa("servientrega", 900), tarifa("servientrega", 20000, { currency: "USD" }), tarifa("servientrega", 18000)],
      }),
    });
    const quotes = await makeEnviaShipping({ ...opciones, pedir }).quote(entrada());
    expect(quotes.map((q) => [q.carrier, q.priceCop])).toEqual([["SERVIENTREGA", 18000]]);
  });

  it("los días salen también del texto: «2-4 días» promete 4 y «24 horas» es 1", async () => {
    const pedir = envia({
      coordinadora: json(200, { data: [tarifa("coordinadora", 10000, { deliveryDate: null, deliveryEstimate: "2-4 días" })] }),
      servientrega: json(200, { data: [tarifa("servientrega", 11000, { deliveryDate: null, deliveryEstimate: "24 horas" })] }),
    });
    const quotes = await makeEnviaShipping({ ...opciones, pedir }).quote(entrada());
    expect(quotes.map((q) => q.deliveryDays)).toEqual([4, 1]);
  });

  it("sin ciudad conocida, ciudad ambigua o un /locate que devuelve otra ciudad: no cotiza", async () => {
    const pedir = envia({ coordinadora: json(200, { data: [tarifa("coordinadora", 10000)] }) });
    const envio = makeEnviaShipping({ ...opciones, pedir });
    expect(await envio.quote(entrada({ destinationCityName: "Springfield" }))).toEqual([]);
    expect(await envio.quote(entrada({ destinationCityName: "Barbosa" }))).toEqual([]);
    expect(pedir).not.toHaveBeenCalled();

    const otra = envia({ coordinadora: json(200, { data: [tarifa("coordinadora", 10000)] }) }, { city: "05002000", name: "ABEJORRAL" });
    expect(await makeEnviaShipping({ ...opciones, pedir: otra }).quote(entrada())).toEqual([]);
    expect(otra.mock.calls.some(([u]) => String(u).endsWith("/ship/rate/"))).toBe(false);
  });

  it("con el departamento aparte resuelve una ciudad repetida", async () => {
    const pedir = envia(
      { coordinadora: json(200, { data: [tarifa("coordinadora", 12000)] }) },
      { city: "68077000", name: "BARBOSA" },
    );
    const quotes = await makeEnviaShipping({ ...opciones, pedir }).quote(
      entrada({ destinationCityName: "Barbosa", destinationDepartment: "Santander" }),
    );
    expect(quotes).toHaveLength(1);
    expect(JSON.parse(String(pedir.mock.calls[0]![1]?.body))).toMatchObject({ city: "Barbosa", state: "SN" });
  });

  it("nunca lanza: si Envia no responde devuelve vacío", async () => {
    const pedir = vi.fn(async () => {
      throw new Error("timeout");
    });
    expect(await makeEnviaShipping({ ...opciones, pedir }).quote(entrada())).toEqual([]);
  });

  it("en modo pruebas usa los servidores de prueba de Envia", async () => {
    const pedir = envia({ coordinadora: json(200, { data: [tarifa("coordinadora", 10000)] }) });
    await makeEnviaShipping({ ...opciones, sandbox: true, pedir }).quote(entrada());
    expect(pedir.mock.calls.every(([u]) => String(u).startsWith("https://api-test.envia.com/"))).toBe(true);
  });
});

describe("ubicarOrigen", () => {
  it("de «Bogotá» saca el código DANE y el de Envia del departamento", async () => {
    const pedir = vi.fn(async () => json(200, { city: "11001000", name: "BOGOTA" }));
    expect(await ubicarOrigen("Bogotá", { pedir })).toEqual({
      originCityName: "Bogotá, D.C.",
      originCityCode: "11001000",
      originState: "DC",
    });
  });

  it("dice por qué no pudo: ciudad desconocida, repetida o que Envia no ubica", async () => {
    const pedir = vi.fn(async () => json(404, {}));
    expect(await ubicarOrigen("Springfield", { pedir })).toEqual({ error: expect.stringMatching(/no encontré/i) });
    expect(await ubicarOrigen("Barbosa", { pedir })).toEqual({ error: expect.stringMatching(/departamento/i) });
    expect(await ubicarOrigen("Medellín", { pedir })).toEqual({ error: expect.stringMatching(/envia/i) });
  });
});
