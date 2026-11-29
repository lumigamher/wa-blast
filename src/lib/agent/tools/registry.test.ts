import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { agentTools, organization } from "@/lib/db/schema";
import { resolveTools } from "./registry";

describe("tool registry", () => {
  it("incluye built-ins habilitadas + conectores http de la org", async () => {
    const { db } = makeTestDb();
    await db
      .insert(organization)
      .values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await db.insert(agentTools).values({
      id: randomUUID(),
      orgId: "o1",
      type: "builtin",
      key: "calcular_total",
      enabled: true,
      configJson: "{}",
      createdAt: new Date(),
    });
    await db.insert(agentTools).values({
      id: randomUUID(),
      orgId: "o1",
      type: "http",
      key: "buscar_producto",
      enabled: true,
      configJson: JSON.stringify({
        name: "buscar_producto",
        description: "Busca producto",
        method: "GET",
        urlTemplate: "https://x/api",
        headers: {},
        auth: { type: "none" },
        params: [{ name: "q", type: "string", required: true, in: "query" }],
        responseMapping: null,
      }),
      createdAt: new Date(),
    });

    const tools = await resolveTools(db, "o1");
    const names = tools.map((t) => t.name).sort();
    expect(names).toContain("calcular_total");
    expect(names).toContain("buscar_producto");
  });

  it("ignora tools deshabilitadas o builtin desconocida", async () => {
    const { db } = makeTestDb();
    await db
      .insert(organization)
      .values({ id: "o2", name: "o2", slug: "o2", createdAt: new Date() });
    await db.insert(agentTools).values({
      id: randomUUID(),
      orgId: "o2",
      type: "builtin",
      key: "no_existe",
      enabled: true,
      configJson: "{}",
      createdAt: new Date(),
    });
    // Solo quedan las tres base encendidas por defecto; la desconocida se ignora.
    expect((await resolveTools(db, "o2")).map((t) => t.name).sort()).toEqual(["calcular_total", "escalar_a_humano", "recopilar_datos"]);
  });

  it("sin filas, escalar_a_humano, calcular_total y recopilar_datos existen (como muestra la pantalla)", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o3", name: "o3", slug: "o3", createdAt: new Date() });
    expect((await resolveTools(db, "o3")).map((t) => t.name).sort()).toEqual(["calcular_total", "escalar_a_humano", "recopilar_datos"]);
  });

  it("una fila con enabled=false apaga la base; solo esa", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o4", name: "o4", slug: "o4", createdAt: new Date() });
    await db.insert(agentTools).values({
      id: randomUUID(), orgId: "o4", type: "builtin", key: "escalar_a_humano", enabled: false, configJson: "{}", createdAt: new Date(),
    });
    expect((await resolveTools(db, "o4")).map((t) => t.name).sort()).toEqual(["calcular_total", "recopilar_datos"]);
  });

  it("con cobrar_en_tienda quita las herramientas del flujo de pedidos viejo", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    const viejas = [
      "crear_pedido",
      "calcular_total",
      "generar_link_pago",
      "cotizar_envio",
      "guardar_direccion_envio",
      "medios_de_pago",
      "registrar_pago",
      "enviar_qr_pago",
    ];
    const tienda = ["cobrar_en_tienda", "opciones_envio_tienda", "buscar_producto", "escalar_a_humano"];
    await db.insert(agentTools).values(
      [...viejas, ...tienda].map((key) => ({
        id: randomUUID(),
        orgId: "o1",
        type: "builtin" as const,
        key,
        enabled: true,
        configJson: "{}",
        createdAt: new Date(),
      })),
    );

    const names = (await resolveTools(db, "o1")).map((t) => t.name).sort();
    expect(names).toEqual([...tienda, "recopilar_datos"].sort());
  });

  it("sin cobrar_en_tienda deja el flujo de pedidos viejo", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await db.insert(agentTools).values(
      ["crear_pedido", "generar_link_pago"].map((key) => ({
        id: randomUUID(),
        orgId: "o1",
        type: "builtin" as const,
        key,
        enabled: true,
        configJson: "{}",
        createdAt: new Date(),
      })),
    );
    const names = (await resolveTools(db, "o1")).map((t) => t.name).sort();
    expect(names).toEqual(["calcular_total", "crear_pedido", "escalar_a_humano", "generar_link_pago", "recopilar_datos"]);
  });
});

