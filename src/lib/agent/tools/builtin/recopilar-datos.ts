import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { conversations } from "@/lib/db/schema";
import { esClaveConocida, saveContactFacts } from "@/lib/agent/customer/profile";
import type { AgentTool } from "../types";

const schema = z.object({
  campos: z.record(z.string(), z.union([z.string(), z.number(), z.array(z.string()).max(20)])),
});

export const recopilarDatos: AgentTool = {
  name: "recopilar_datos",
  description:
    "Guarda en la ficha del cliente lo que vayas sabiendo de él, sin que te lo pida: la ficha se conserva entre atenciones. Claves: nombre, ciudad, email, empresa, cumpleanos, notas (texto corto) e intereses y preferencias (listas que se acumulan, no se pisan: intereses = productos o categorías que busca o le gustan, p. ej. \"teclados mecánicos\"; preferencias = cómo le gusta comprar o que lo atiendan, p. ej. \"paga por transferencia\", \"prefiere envío a domicilio\"). Otras claves se descartan.",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: {
      campos: {
        type: "object",
        properties: {
          nombre: { type: "string" },
          ciudad: { type: "string" },
          email: { type: "string" },
          empresa: { type: "string" },
          cumpleanos: { type: "string" },
          notas: { type: "string" },
          intereses: { type: "array", items: { type: "string" } },
          preferencias: { type: "array", items: { type: "string" } },
        },
      },
    },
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
