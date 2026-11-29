import { describe, expect, it } from "vitest";
import { assertPublicUrl, esIpPrivada, readTextLimited } from "./assert-public-url";

const pub = async () => [{ address: "93.184.216.34" }];

describe("esIpPrivada", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "192.168.0.5", "172.16.0.1", "169.254.169.254", "100.64.0.1",
    "0.0.0.0", "::1", "::", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe",
  ])("%s es privada", (ip) => expect(esIpPrivada(ip)).toBe(true));
  it.each(["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("%s es pública", (ip) =>
    expect(esIpPrivada(ip)).toBe(false),
  );
});

describe("assertPublicUrl", () => {
  it("acepta https que resuelve a IP pública", async () => {
    const u = await assertPublicUrl("https://api.ejemplo.com/v1", { resolver: pub });
    expect(u.hostname).toBe("api.ejemplo.com");
  });
  it("rechaza http", async () => {
    await expect(assertPublicUrl("http://api.ejemplo.com", { resolver: pub })).rejects.toThrow(/https/);
  });
  it("rechaza localhost y hosts internos", async () => {
    await expect(assertPublicUrl("https://localhost/x", { resolver: pub })).rejects.toThrow();
    await expect(assertPublicUrl("https://db.internal/x", { resolver: pub })).rejects.toThrow();
  });
  it("rechaza IPs literales privadas, metadata de la nube y mapeadas", async () => {
    for (const h of ["127.0.0.1", "169.254.169.254", "10.0.0.1", "100.64.1.1", "[::1]", "[fc00::1]", "[fe80::1]", "[::ffff:127.0.0.1]"]) {
      await expect(assertPublicUrl(`https://${h}/`, { resolver: pub })).rejects.toThrow();
    }
  });
  it("rechaza dominios que resuelven a IP privada (cualquiera de las respuestas)", async () => {
    const r = async () => [{ address: "93.184.216.34" }, { address: "10.0.0.7" }];
    await expect(assertPublicUrl("https://malo.ejemplo.com", { resolver: r })).rejects.toThrow(/privada/);
  });
  it("rechaza si no resuelve", async () => {
    const r = async () => {
      throw new Error("ENOTFOUND");
    };
    await expect(assertPublicUrl("https://nada.ejemplo.com", { resolver: r })).rejects.toThrow(/resolver/);
  });
  it("rechaza credenciales en la URL y URLs inválidas", async () => {
    await expect(assertPublicUrl("https://u:p@api.ejemplo.com", { resolver: pub })).rejects.toThrow();
    await expect(assertPublicUrl("no es url", { resolver: pub })).rejects.toThrow();
  });
  it("permite http://localhost solo fuera de producción", async () => {
    await expect(assertPublicUrl("http://localhost:11434/v1")).resolves.toBeInstanceOf(URL);
    const prev = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = "production";
    try {
      await expect(assertPublicUrl("http://localhost:11434/v1")).rejects.toThrow();
    } finally {
      (process.env as Record<string, string>).NODE_ENV = prev ?? "test";
    }
  });
});

describe("readTextLimited", () => {
  it("lee texto dentro del tope y rechaza lo que lo excede", async () => {
    expect(await readTextLimited(new Response("hola"), 100)).toBe("hola");
    await expect(readTextLimited(new Response("x".repeat(500)), 100)).rejects.toThrow(/grande/);
  });
});
