import { z } from "zod";
import { cobrar, enviarAlCliente, juntarItems, prepararBolsa, reenviarLinkVivo } from "@/lib/tienda/cobro";
import { ErrorTienda, FallaTienda } from "@/lib/tienda/medusa-store";
import { textoOpcionesEnvio } from "@/lib/tienda/mensajes";
import type { AgentTool, ToolResult } from "../types";

const texto = z.string().trim().min(1);

// Sin ningún campo de dinero: el modelo no tiene dónde poner un precio.
const schema = z.object({
  items: z
    .array(z.object({ variantId: texto, cantidad: z.number().int().positive() }))
    .min(1)
    .transform(juntarItems),
  cliente: z.object({ nombre: texto, correo: z.string().trim().pipe(z.email()) }),
  direccion: z.object({
    linea1: texto,
    linea2: z.string().trim().optional(),
    ciudad: texto,
    departamento: texto,
  }),
});

const NOTA = "El resumen y el link ya le llegaron al cliente. No repitas cifras ni el link.";

const ESCALAR =
  "La tienda tuvo un problema técnico. No le des detalles al cliente: dile que una persona lo va a revisar y llama escalar_a_humano.";

/**
 * Lo que se le puede decir al cliente y las instrucciones para el modelo pasan tal cual.
 * Una falla técnica (rutas, códigos HTTP, errores de WhatsApp) se queda en el log y al
 * modelo solo le llega que escale.
 */
export function errorDeTienda(e: unknown): ToolResult {
  if (e instanceof ErrorTienda && !(e instanceof FallaTienda)) return { ok: false, error: e.message };
  console.error("[tienda] falla técnica:", e instanceof Error ? e.message : String(e));
  return { ok: false, error: ESCALAR };
}

export const opcionesEnvioTienda: AgentTool = {
  name: "opciones_envio_tienda",
  description:
    "Arma el pedido en la tienda con los productos (variantId de buscar_producto), el cliente y la dirección, y le envía al cliente las opciones de envío con su precio. Nunca escribas precios, envío ni totales: los manda esta herramienta.",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            variantId: { type: "string", description: "id de la variante que dio buscar_producto" },
            cantidad: { type: "integer", minimum: 1 },
          },
          required: ["variantId", "cantidad"],
        },
      },
      cliente: {
        type: "object",
        properties: {
          nombre: { type: "string", description: "nombre completo" },
          correo: { type: "string" },
        },
        required: ["nombre", "correo"],
      },
      direccion: {
        type: "object",
        properties: {
          linea1: { type: "string", description: "dirección con barrio" },
          linea2: { type: "string", description: "apto, torre, indicaciones" },
          ciudad: { type: "string" },
          departamento: { type: "string" },
        },
        required: ["linea1", "ciudad", "departamento"],
      },
    },
    required: ["items", "cliente", "direccion"],
  },
  escalates: false,
  async run(args, ctx) {
    const d = schema.parse(args);
    try {
      const r = await prepararBolsa(ctx, d);
      if (r.tipo === "link-vivo") {
        if (!r.mismaBolsa)
          return {
            ok: false,
            error: `El cliente ya tiene un link de pago vivo hasta las ${r.venceA}. Que pague ese o espere a que venza para cambiar el pedido.`,
          };
        const { venceA } = await reenviarLinkVivo(ctx, r.pedidoId);
        return { ok: true, data: { enviado: true, venceA, nota: NOTA } };
      }
      if (r.opciones.length === 1) {
        const { venceA } = await cobrar(ctx, r.pedidoId);
        return { ok: true, data: { enviado: true, venceA, nota: NOTA } };
      }
      await enviarAlCliente(ctx, textoOpcionesEnvio(r.opciones));
      return {
        ok: true,
        data: {
          opciones: r.opciones.map((o, i) => ({ n: i + 1, nombre: o.nombre })),
          siguiente: "Cuando el cliente elija, llama cobrar_en_tienda con el número de la opción que eligió.",
        },
      };
    } catch (e) {
      return errorDeTienda(e);
    }
  },
};
