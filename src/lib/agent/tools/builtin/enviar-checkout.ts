import { and, eq, desc } from "drizzle-orm";
import { z } from "zod";
import { conversations, orders } from "@/lib/db/schema";
import { getAgentConfig } from "@/lib/agent/config";
import { getOrgSettings } from "@/lib/org/settings";
import { sendText, sendFlow } from "@/lib/meta/client";
import { recipientFrom } from "@/lib/meta/recipient";
import { buildOrderSummaryText } from "@/lib/agent/payments/summary";
import type { AgentTool } from "../types";
import { recordOutboundText } from "./_record-outbound";

const schema = z.object({
  orderId: z.string().optional(),
});

export const enviarCheckout: AgentTool = {
  name: "enviar_checkout",
  description:
    "Envía al cliente el resumen del pedido y el formulario de checkout (Flow) para elegir medio de pago y datos de entrega. Úsalo cuando el cliente confirma el pedido.",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: {
      orderId: {
        type: "string",
      },
    },
  },
  escalates: false,
  async run(args, ctx) {
    const { orderId } = schema.parse(args);

    // Resolve order
    let order;
    if (orderId) {
      const [row] = await ctx.db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.id, orderId),
            eq(orders.orgId, ctx.orgId),
            eq(orders.conversationId, ctx.conversationId),
          ),
        );
      order = row;
    } else {
      // Get latest pending order for this conversation
      const [row] = await ctx.db
        .select()
        .from(orders)
        .where(and(eq(orders.orgId, ctx.orgId), eq(orders.conversationId, ctx.conversationId)))
        .orderBy(desc(orders.createdAt))
        .limit(1);
      order = row;
    }

    if (!order || order.status !== "pendiente") {
      return { ok: false, error: "No hay un pedido para enviar" };
    }

    // Get agent config
    const config = await getAgentConfig(ctx.db, ctx.orgId);
    if (!config.checkoutFlowId) {
      return { ok: false, error: "No hay Flow de checkout configurado" };
    }

    // Get org settings
    const settings = await getOrgSettings(ctx.db, ctx.orgId);

    // Get conversation phone
    const [conv] = await ctx.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, ctx.conversationId));

    // Un usuario con username puede no tener teléfono nunca: basta con que la
    // conversación tenga alguna identidad para poder escribirle.
    if (!conv || (!conv.phone && !conv.bsuid)) {
      return { ok: false, error: "Conversación sin destinatario" };
    }
    const destinatario = recipientFrom(conv);

    // Send text with order summary
    const textResult = await sendText(settings, {
      to: destinatario,
      body: buildOrderSummaryText(order),
    });

    if ("error" in textResult) {
      return { ok: false, error: textResult.error.message };
    }

    const resumen = buildOrderSummaryText(order);
    await recordOutboundText(ctx.db, {
      orgId: ctx.orgId,
      conversationId: ctx.conversationId,
      wamid: textResult.wamid,
      body: resumen,
    });

    // Send flow
    const flowResult = await sendFlow(settings, {
      to: destinatario,
      flowId: config.checkoutFlowId,
      cta: "Pagar",
      bodyText: "Completa tu compra",
    });

    if ("error" in flowResult) {
      // El resumen ya salió: el modelo no debe repetirlo al reintentar.
      return {
        ok: false,
        error: `El resumen del pedido YA se envió al cliente, pero el formulario de pago no se pudo enviar (${flowResult.error.message}). No repitas el resumen: dile que en un momento le llega el formulario, o escala a una persona.`,
      };
    }

    await recordOutboundText(ctx.db, {
      orgId: ctx.orgId,
      conversationId: ctx.conversationId,
      wamid: flowResult.wamid,
      body: "Completa tu compra",
      type: "interactive",
    });

    return { ok: true, data: { enviado: true, orderId: order.id } };
  },
};
