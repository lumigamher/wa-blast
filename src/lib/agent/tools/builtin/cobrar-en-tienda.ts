import { z } from "zod";
import { cobrar, pedidoActivo } from "@/lib/tienda/cobro";
import type { AgentTool } from "../types";
import { errorDeTienda } from "./opciones-envio-tienda";

// Solo el número de la opción que eligió el cliente: el modelo no tiene dónde poner un precio.
// Las claves internas no llegan al turno siguiente (el historial solo trae los mensajes), el número sí.
// Vacío o null es "sin número" (z.coerce los volvería 0, una opción que no existe).
const sinNumero = (v: unknown) => (v === null || (typeof v === "string" && v.trim() === "") ? undefined : v);
const schema = z.object({ opcion: z.preprocess(sinNumero, z.coerce.number().int().optional()) });

const NOTA = "El resumen y el link ya le llegaron al cliente. No repitas cifras ni el link.";

export const cobrarEnTienda: AgentTool = {
  name: "cobrar_en_tienda",
  description:
    "Úsala cuando el cliente ya eligió el envío entre las opciones que mandó opciones_envio_tienda. Aplica esa opción, crea el link de pago y le manda al cliente el resumen con el link. Nunca escribas precios, envío ni totales: los manda esta herramienta.",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: {
      opcion: {
        type: "integer",
        minimum: 1,
        description:
          "número de la opción de envío que eligió el cliente (1 = la primera de la lista). Si solo hubo una opción, puede ir vacío.",
      },
    },
  },
  escalates: false,
  async run(args, ctx) {
    const parsed = schema.safeParse(args);
    if (!parsed.success)
      return { ok: false, error: "opcion tiene que ser el número de la opción de envío que eligió el cliente." };
    const { opcion } = parsed.data;
    try {
      // El pedido en curso de la conversación, aunque el tablero lo haya movido de estado.
      const pedido = await pedidoActivo(ctx);
      if (!pedido)
        return { ok: false, error: "No hay un pedido pendiente de la tienda. Llama opciones_envio_tienda primero." };
      const { venceA, linkPrevioCon } = await cobrar(ctx, pedido.id, opcion);
      if (linkPrevioCon)
        return {
          ok: true,
          data: {
            enviado: true,
            venceA,
            nota: `El cliente ya tenía un link de pago vivo con el envío ${linkPrevioCon}; se le reenvió ese mismo link y no se cobró la otra opción. Dile que ese link sirve hasta las ${venceA} y que, si quiere cambiar el envío, debe esperar a que venza. No repitas cifras ni el link.`,
          },
        };
      return { ok: true, data: { enviado: true, venceA, nota: NOTA } };
    } catch (e) {
      return errorDeTienda(e);
    }
  },
};
