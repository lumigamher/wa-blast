import { and, desc, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { orders } from "@/lib/db/schema";
import { cobrar } from "@/lib/tienda/cobro";
import type { AgentTool } from "../types";
import { errorDeTienda } from "./opciones-envio-tienda";

// Solo el número de la opción que eligió el cliente: el modelo no tiene dónde poner un precio.
// Las claves internas no llegan al turno siguiente (el historial solo trae los mensajes), el número sí.
const schema = z.object({ opcion: z.coerce.number().int().optional() });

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
      // El pedido es el último pendiente de la conversación que ya tiene bolsa en Medusa.
      const [pedido] = await ctx.db
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.orgId, ctx.orgId),
            eq(orders.conversationId, ctx.conversationId),
            eq(orders.status, "pendiente"),
            isNotNull(orders.medusaCartId),
          ),
        )
        .orderBy(desc(orders.createdAt))
        .limit(1);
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
