import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateTemplateCache, type GraphCreds } from "@/lib/meta/graph";
import { PLANTILLAS_TIENDA, crearPlantillasFaltantes, estadoPlantillasTienda } from "./plantillas";

const creds: GraphCreds = { accessToken: "tok", wabaId: "waba1", phoneId: "ph1" };

type Llamada = { url: string; method: string; body: string | null };

/** Falsea el fetch de Graph: GET devuelve las plantillas dadas, POST responde con `post`. */
function graphFalso(existentes: { name: string; status: string }[], post?: (body: string) => Response) {
  const llamadas: Llamada[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      llamadas.push({ url, method, body: (init?.body as string) ?? null });
      if (method === "POST") {
        return post?.(String(init?.body)) ?? new Response(JSON.stringify({ id: "t1", status: "PENDING" }));
      }
      return new Response(JSON.stringify({ data: existentes.map((t, i) => ({ id: `i${i}`, language: "es", components: [], ...t })) }));
    }),
  );
  return llamadas;
}

describe("plantillas de la tienda", () => {
  beforeEach(() => invalidateTemplateCache());
  afterEach(() => vi.unstubAllGlobals());

  it("marca falta la que no existe en la WABA", async () => {
    graphFalso([{ name: "otra_cosa", status: "APPROVED" }]);
    const r = await estadoPlantillasTienda(creds);
    expect(r).toEqual([
      { nombre: "pedido_pagado", estado: "falta" },
      { nombre: "pedido_despachado", estado: "falta" },
    ]);
  });

  it("devuelve el estado de Meta cuando la plantilla existe", async () => {
    graphFalso([
      { name: "pedido_pagado", status: "APPROVED" },
      { name: "pedido_despachado", status: "PENDING" },
    ]);
    const r = await estadoPlantillasTienda(creds);
    expect(r).toEqual([
      { nombre: "pedido_pagado", estado: "APPROVED" },
      { nombre: "pedido_despachado", estado: "PENDING" },
    ]);
  });

  it("crea solo las que faltan", async () => {
    const llamadas = graphFalso([
      { name: "pedido_pagado", status: "PENDING" },
      { name: "pedido_despachado", status: "APPROVED" },
    ]);
    const r = await crearPlantillasFaltantes(creds);
    expect(r).toEqual({ creadas: [], errores: [] });
    expect(llamadas.some((l) => l.method === "POST")).toBe(false);
  });

  it("crea la que falta con cuerpo, idioma y categoría de la definición", async () => {
    const llamadas = graphFalso([{ name: "pedido_despachado", status: "APPROVED" }]);
    const r = await crearPlantillasFaltantes(creds);
    expect(r).toEqual({ creadas: ["pedido_pagado"], errores: [] });
    const post = llamadas.find((l) => l.method === "POST");
    const cuerpo = JSON.parse(post?.body ?? "{}");
    expect(cuerpo.name).toBe("pedido_pagado");
    expect(cuerpo.language).toBe("es");
    expect(cuerpo.category).toBe("UTILITY");
    expect(PLANTILLAS_TIENDA[0].body.text).toContain("{{3}}");
  });

  it("un error de Meta se devuelve por plantilla y no corta las demás", async () => {
    graphFalso([], () => new Response(JSON.stringify({ error: { message: "Cuerpo inválido", code: 100 } }), { status: 400 }));
    const r = await crearPlantillasFaltantes(creds);
    expect(r.creadas).toEqual([]);
    expect(r.errores).toHaveLength(PLANTILLAS_TIENDA.length);
    expect(r.errores[0].nombre).toBe("pedido_pagado");
    expect(r.errores[0].error).toContain("Cuerpo inválido");
  });

  it("pedido_despachado va con el cuerpo y el ejemplo del spec", async () => {
    const llamadas = graphFalso([{ name: "pedido_pagado", status: "APPROVED" }]);
    const r = await crearPlantillasFaltantes(creds);
    expect(r).toEqual({ creadas: ["pedido_despachado"], errores: [] });
    const cuerpo = JSON.parse(llamadas.find((l) => l.method === "POST")?.body ?? "{}");
    expect(cuerpo.name).toBe("pedido_despachado");
    expect(cuerpo.language).toBe("es");
    expect(cuerpo.category).toBe("UTILITY");
    expect(PLANTILLAS_TIENDA.find((p) => p.name === "pedido_despachado")?.body).toEqual({
      text: "Hola {{1}}, tu pedido en luladev #{{2}} ya salió con la guía {{3}}. Si tienes alguna duda, responde este mensaje.",
      example: ["Laura", "1234", "240012345678"],
    });
  });
});

describe("reglas de Meta para las plantillas de la tienda", () => {
  it("ningún cuerpo empieza ni termina con una variable", () => {
    for (const p of PLANTILLAS_TIENDA) {
      const texto = p.body.text.trim();
      expect(texto, p.name).not.toMatch(/^\{\{\d+\}\}/);
      expect(texto, p.name).not.toMatch(/\{\{\d+\}\}[.!?…]?$/);
    }
  });
});
