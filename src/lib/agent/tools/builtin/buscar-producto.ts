import { z } from "zod";
import { getCatalogConfig } from "../../integrations/catalog/config";
import { getCatalogProvider } from "../../integrations/catalog/index";
import type { Product } from "../../integrations/catalog/types";
import { colorParecido, quitarColores } from "../../catalog/colores";
import type { AgentTool } from "../types";

/** A cada variante le suma cómo se ve su color en palabras comunes. */
function conColores(productos: Product[]) {
  return productos.map((p) => ({
    ...p,
    variants: p.variants?.map((v) => {
      const parecido = colorParecido(v.label);
      return parecido ? { ...v, colorParecido: parecido } : v;
    }),
  }));
}

const schema = z.object({
  query: z.string().min(1),
});

export const buscarProducto: AgentTool = {
  name: "buscar_producto",
  description:
    "Busca productos en el catálogo por nombre. Úsalo cuando el cliente pregunta por productos o precios. Busca por el producto, no por el color: los colores vienen en las variantes, cada una con colorParecido (cómo se ve en palabras comunes).",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: {
      query: { type: "string" },
    },
    required: ["query"],
  },
  escalates: false,
  async run(args, ctx) {
    const { query } = schema.parse(args);

    const cfg = await getCatalogConfig(ctx.db, ctx.orgId);
    if (!cfg) {
      return { ok: false, error: "Catálogo no configurado" };
    }

    const provider = getCatalogProvider({
      provider: cfg.provider,
      db: ctx.db,
      orgId: ctx.orgId,
      credentials: cfg.credentials,
      config: cfg.config,
    });

    let productos = await provider.search({ query, limit: 10 });
    // "iPhone lila" no encuentra nada porque el catálogo dice "Glaciar": se
    // reintenta sin el color y el modelo elige la variante más parecida.
    if (productos.length === 0) {
      const sinColor = quitarColores(query);
      if (sinColor && sinColor !== query.trim()) {
        productos = await provider.search({ query: sinColor, limit: 10 });
      }
    }

    return { ok: true, data: { productos: conColores(productos) } };
  },
};
