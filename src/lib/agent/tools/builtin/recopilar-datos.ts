import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { conversations } from "@/lib/db/schema";
import { esClaveConocida, saveContactFacts } from "@/lib/agent/customer/profile";
import type { AgentTool } from "../types";

const schema = z.object({
  campos: z.record(z.string(), z.union([z.string(), z.number()])),
});

export const recopilarDatos: AgentTool = {
  name: "recopilar_datos",
  description:
    "Guarda en la ficha del cliente los datos que proporcione (solo estas claves: nombre, ciudad, email, empresa, cumpleanos, notas; las demás se descartan). Los valores son texto corto en una línea.",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: { campos: { type: "object" } },
    required: ["campos"],
  },
  async run(args, ctx) {
    const { campos } = schema.parse(args);
    const [conv] = await ctx.db
      .select({ contactId: conversations.contactId })
      .from(conversations)
      .where(and(eq(conversations.id, ctx.conversationId), eq(conversations.orgId, ctx.orgId)));
    if (conv?.contactId) await saveContactFacts(ctx.db, ctx.orgId, conv.contactId, campos);
    const claves = Object.keys(campos);
    const guardados = claves.filter(esClaveConocida);
    const ignorados = claves.filter((k) => !esClaveConocida(k));
    return { ok: true, data: ignorados.length ? { guardados, ignorados } : { guardados } };
  },
};
