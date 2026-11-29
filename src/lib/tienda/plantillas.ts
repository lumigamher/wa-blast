import { MetaApiError, createTemplate, listTemplates, type GraphCreds } from "@/lib/meta/graph";
import type { CreateTemplateInput } from "@/lib/meta/types";

// Plantillas de WhatsApp que necesita la tienda. Esta lista es la única fuente:
// los avisos de pago y de despacho y la sección de Configuración › Meta leen de aquí.

export const PLANTILLA_PEDIDO_PAGADO = "pedido_pagado";

/** Cuerpo de `pedido_pagado`: {{1}} nombre, {{2}} total, {{3}} número de pedido. */
export const CUERPO_PEDIDO_PAGADO =
  "Hola {{1}}, recibimos tu pago de {{2}}. Tu pedido en luladev es el #{{3}} y ya lo estamos alistando.";

export const PLANTILLA_PEDIDO_DESPACHADO = "pedido_despachado";

/** Cuerpo de `pedido_despachado`: {{1}} nombre, {{2}} número de pedido, {{3}} número de guía. */
export const CUERPO_PEDIDO_DESPACHADO = "Hola {{1}}, tu pedido en luladev #{{2}} ya salió con la guía {{3}}. Si tienes alguna duda, responde este mensaje.";

export const PLANTILLAS_TIENDA: CreateTemplateInput[] = [
  {
    name: PLANTILLA_PEDIDO_PAGADO,
    language: "es",
    category: "UTILITY",
    body: { text: CUERPO_PEDIDO_PAGADO, example: ["Laura", "$77.700", "1234"] },
  },
  {
    name: PLANTILLA_PEDIDO_DESPACHADO,
    language: "es",
    category: "UTILITY",
    body: { text: CUERPO_PEDIDO_DESPACHADO, example: ["Laura", "1234", "240012345678"] },
  },
];

export type EstadoPlantilla = {
  nombre: string;
  estado: "APPROVED" | "PENDING" | "REJECTED" | "PAUSED" | "falta";
};

/** Estado de cada plantilla de la tienda en la WABA conectada (lectura fresca, sin caché). */
export async function estadoPlantillasTienda(creds: GraphCreds): Promise<EstadoPlantilla[]> {
  const existentes = await listTemplates(creds, { fresh: true });
  return PLANTILLAS_TIENDA.map((p) => {
    const t = existentes.find((e) => e.name === p.name && e.language === p.language);
    return { nombre: p.name, estado: t ? t.status : "falta" };
  });
}

/** Crea las que no existen. Un error de Meta queda por plantilla y no corta las demás. */
export async function crearPlantillasFaltantes(
  creds: GraphCreds,
): Promise<{ creadas: string[]; errores: { nombre: string; error: string }[] }> {
  const estados = await estadoPlantillasTienda(creds);
  const faltan = PLANTILLAS_TIENDA.filter((p) => estados.find((e) => e.nombre === p.name)?.estado === "falta");
  const creadas: string[] = [];
  const errores: { nombre: string; error: string }[] = [];
  for (const p of faltan) {
    try {
      await createTemplate(creds, p);
      creadas.push(p.name);
    } catch (e) {
      const error = e instanceof MetaApiError ? e.message : e instanceof Error ? e.message : String(e);
      errores.push({ nombre: p.name, error });
    }
  }
  return { creadas, errores };
}
