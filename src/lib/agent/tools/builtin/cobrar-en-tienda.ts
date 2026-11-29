import { and, desc, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { orders } from "@/lib/db/schema";
import { cobrar } from "@/lib/tienda/cobro";
import type { AgentTool } from "../types";
import { errorDeTienda } from "./opciones-envio-tienda";

// Solo la clave de la opción: el modelo no tiene dónde poner un precio.
const schema = z.object({ clave: z.string().trim().min(1) });

export const cobrarEnTienda: AgentTool = {
  name: "cobrar_en_tienda",
  description:
    "Úsala cuando el cliente ya eligió el envío entre las opciones que mandó opciones_envio_tienda. Aplica esa opción, crea el link de pago y le manda al cliente el resumen con el link. Nunca escribas precios, envío ni totales: los manda esta herramienta.",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: {
      clave: { type: "string", description: "clave de la opción de envío que eligió el cliente" },
    },
    required: ["clave"],
  },
  escalates: false,
  async run(args, ctx) {
    const { clave } = schema.parse(args);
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
      const { venceA } = await cobrar(ctx, pedido.id, clave);
      return {
        ok: true,
        data: {
          enviado: true,
          venceA,
          nota: "El resumen y el link ya le llegaron al cliente. No repitas cifras ni el link.",
        },
      };
    } catch (e) {
      return errorDeTienda(e);
    }
  },
};
