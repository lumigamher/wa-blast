import { z } from "zod";

/**
 * Lista blanca de lo que el panel puede guardar en la config del agente.
 * Todo campo desconocido (orgId, maxStepsPerTurn, businessHoursJson, ...) se descarta.
 * monthlyCostCapCop: entero >= 1, o null/0/vacío = sin tope.
 */
export const agentConfigInputSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().trim().min(1, "Ponle un nombre al agente").max(80, "El nombre admite máximo 80 caracteres").optional(),
  systemPrompt: z.string().max(20_000, "Las instrucciones admiten máximo 20.000 caracteres").optional(),
  provider: z.enum(["openai", "anthropic"]).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  temperature: z.number().min(0).max(1).optional(),
  fallbackMessage: z.string().trim().min(1, "El mensaje de respaldo no puede quedar vacío").max(1000, "El mensaje de respaldo admite máximo 1.000 caracteres").optional(),
  monthlyCostCapCop: z
    .union([z.number(), z.null()])
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      if (v === null || v === 0) return null;
      if (!Number.isInteger(v) || v < 1 || v > 1_000_000_000) {
        ctx.addIssue({ code: "custom", message: "El tope mensual debe ser un número entero de 1 en adelante, o vacío para sin tope" });
        return z.NEVER;
      }
      return v;
    }),
  templateId: z.string().max(40).nullable().optional(),
  checkoutFlowId: z.string().trim().max(120).nullable().optional(),
  typingIndicator: z.boolean().optional(),
  readReceipts: z.boolean().optional(),
});

export type AgentConfigInput = z.infer<typeof agentConfigInputSchema>;
