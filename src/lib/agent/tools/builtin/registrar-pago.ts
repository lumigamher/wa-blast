import { z } from "zod";
import { registrarPago as registrarPagoFn } from "../../payments/register";
import type { AgentTool } from "../types";

const schema = z.object({
  medioDePago: z.string().min(1),
  orderId: z.string().optional(),
});

export const registrarPago: AgentTool = {
  name: "registrar_pago",
  description:
    "Registra que el cliente dice que pagó un pedido (idealmente tras mandar el comprobante en foto) y enlaza la última imagen como comprobante. El pago queda POR VERIFICAR: una persona del equipo lo revisa. Dile al cliente que recibiste el comprobante y que el equipo lo confirma en breve; nunca le digas que el pago ya quedó confirmado.",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: {
      medioDePago: { type: "string" },
      orderId: { type: "string" },
    },
    required: ["medioDePago"],
  },
  escalates: false,
  async run(args, ctx) {
    const { medioDePago, orderId } = schema.parse(args);

    const r = await registrarPagoFn(ctx.db, {
      orgId: ctx.orgId,
      conversationId: ctx.conversationId,
      orderId,
      medioDePago,
    });

    if (r.ok) {
      return { ok: true, data: { orderId: r.orderId, estadoPago: "por verificar por el equipo" } };
    } else {
      return { ok: false, error: r.error };
    }
  },
};
