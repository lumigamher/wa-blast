import { z } from "zod";
import { getCatalogConfig } from "../../integrations/catalog/config";
import { getCatalogProvider } from "../../integrations/catalog/index";
import type { AgentTool } from "../types";

const schema = z.object({
  items: z
    .array(
      z.object({
        nombre: z.string().min(1),
        cantidad: z.number().positive(),
        /** Si viene productId, el precio sale del catálogo y este valor se ignora. */
        precioUnitario: z.number().nonnegative().optional(),
        productId: z.string().min(1).optional(),
        variantId: z.string().min(1).optional(),
      }),
    )
    .min(1),
});

export const calcularTotal: AgentTool = {
  name: "calcular_total",
  description:
    "Calcula el total de una lista de items (cantidad x precio unitario). Úsalo SIEMPRE para sumar; nunca calcules tú. Para productos del catálogo pasa productId (y variantId si aplica) tal como los devolvió buscar_producto: el precio lo toma el servidor del catálogo. Solo usa precioUnitario para items que no están en el catálogo.",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            nombre: { type: "string" },
            cantidad: { type: "number" },
            productId: { type: "string" },
            variantId: { type: "string" },
            precioUnitario: { type: "number" },
          },
          required: ["nombre", "cantidad"],
        },
      },
    },
    required: ["items"],
  },
  async run(args, ctx) {
    const { items } = schema.parse(args);

    const cfg = items.some((i) => i.productId) ? await getCatalogConfig(ctx.db, ctx.orgId) : null;
    const provider = items.some((i) => i.productId)
      ? getCatalogProvider({
          provider: cfg?.provider ?? "internal",
          db: ctx.db,
          orgId: ctx.orgId,
          credentials: cfg?.credentials ?? {},
          config: cfg?.config ?? {},
        })
      : null;

    const desglose: { nombre: string; cantidad: number; precioUnitario: number; subtotal: number }[] = [];
    for (const i of items) {
      let precio = i.precioUnitario;
      let nombre = i.nombre;
      if (i.productId) {
        const p = await provider!.get(i.productId);
        if (!p) {
          return { ok: false, error: `El producto ${i.productId} no está en el catálogo: búscalo con buscar_producto y usa el id que devuelve.` };
        }
        if (i.variantId) {
          const v = p.variants?.find((x) => x.id === i.variantId);
          if (!v) return { ok: false, error: `La variante ${i.variantId} no existe en «${p.name}».` };
          precio = v.priceCop;
          nombre = `${p.name} (${v.label})`;
        } else {
          precio = p.priceCop;
          nombre = p.name;
        }
      } else if (precio === undefined) {
        return { ok: false, error: `Falta el precio de «${i.nombre}»: pasa productId del catálogo o precioUnitario.` };
      }
      desglose.push({ nombre, cantidad: i.cantidad, precioUnitario: precio, subtotal: i.cantidad * precio });
    }
    const total = desglose.reduce((s, i) => s + i.subtotal, 0);
    return { ok: true, data: { total, desglose } };
  },
};
