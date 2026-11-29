import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { productImages, productVariants, products } from "@/lib/db/schema";
import { imageUrl } from "@/lib/agent/catalog/images";
import type { CatalogProvider, Product, ProductVariant, ProductImage } from "./types";

type ProductRow = { id: string; name: string; priceCop: number; description: string | null; available: boolean };

/** Variantes e imágenes de TODOS los productos en 2 consultas (no 2 por producto). */
async function enrichProducts(db: DB, orgId: string, rows: ProductRow[]): Promise<Product[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const vRows = await db
    .select()
    .from(productVariants)
    .where(and(eq(productVariants.orgId, orgId), inArray(productVariants.productId, ids)))
    .orderBy(asc(productVariants.sortOrder));
  const iRows = await db
    .select()
    .from(productImages)
    .where(and(eq(productImages.orgId, orgId), inArray(productImages.productId, ids)))
    .orderBy(asc(productImages.sortOrder));
  return rows.map((row) => {
    const variants: ProductVariant[] = vRows
      .filter((v) => v.productId === row.id)
      .map((v) => ({ id: v.id, label: v.label, priceCop: v.priceCop ?? row.priceCop, sku: v.sku, available: v.available }));
    const images: ProductImage[] = iRows
      .filter((r) => r.productId === row.id)
      .map((r) => ({ url: imageUrl(r), label: r.label, variantId: r.variantId }));
    return {
      id: row.id,
      name: row.name,
      priceCop: row.priceCop,
      description: row.description ?? undefined,
      available: row.available,
      variants,
      images,
    };
  });
}

/** Escapa % _ \ para usarlos literales dentro de un LIKE ... ESCAPE '\'. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function makeInternalCatalog(db: DB, orgId: string): CatalogProvider {
  return {
    async search({ query, limit = 10 }): Promise<Product[]> {
      // Cada palabra debe aparecer en el nombre (en cualquier orden): "camiseta roja" encuentra "Camiseta Roja Talla M".
      const palabras = query.toLowerCase().split(/\s+/).filter(Boolean);
      if (palabras.length === 0) return [];
      const rows = await db
        .select()
        .from(products)
        .where(
          and(
            eq(products.orgId, orgId),
            eq(products.available, true),
            ...palabras.map((w) => sql`lower(${products.name}) like ${`%${escapeLike(w)}%`} escape '\\'`),
          ),
        )
        .limit(limit);

      return enrichProducts(db, orgId, rows);
    },

    async get(id: string): Promise<Product | null> {
      const row = await db
        .select()
        .from(products)
        .where(and(eq(products.id, id), eq(products.orgId, orgId)))
        .get();

      if (!row) {
        return null;
      }

      return (await enrichProducts(db, orgId, [row]))[0] ?? null;
    },
  };
}
