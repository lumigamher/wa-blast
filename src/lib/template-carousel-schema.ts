import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/lib/db/client";
import { mediaAssets } from "@/lib/db/schema";

const cardButton = z.discriminatedUnion("type", [
  z.object({ type: z.literal("QUICK_REPLY"), text: z.string().min(1).max(25) }),
  z.object({ type: z.literal("URL"), text: z.string().min(1).max(25), url: z.string().url().max(2000) }),
  z.object({
    type: z.literal("PHONE_NUMBER"),
    text: z.string().min(1).max(25),
    phone_number: z.string().min(5).max(20),
  }),
]);

const card = z.object({
  headerFormat: z.enum(["IMAGE", "VIDEO"]),
  handle: z.string().min(1),
  assetId: z.string().min(1),
  body: z.string().min(1, "Cada tarjeta necesita un texto").max(160, "El texto de cada tarjeta admite máximo 160 caracteres"),
  bodyExample: z.string().max(160),
  buttons: z.array(cardButton).min(1, "Cada tarjeta necesita al menos un botón").max(2, "Máximo 2 botones por tarjeta"),
});

/** Mismo criterio que la plantilla normal: nombre ^[a-z0-9_]+$ y longitudes de Meta. */
export const carouselInputSchema = z.object({
  name: z
    .string()
    .min(3, "El nombre necesita al menos 3 caracteres")
    .max(64)
    .regex(/^[a-z0-9_]+$/, "Usa solo minúsculas, números y guiones bajos"),
  language: z.string().min(2).max(10),
  category: z.enum(["UTILITY", "MARKETING", "AUTHENTICATION"]),
  body: z.string().min(1, "Escribe el mensaje principal").max(1024, "El mensaje principal admite máximo 1024 caracteres"),
  bodyExample: z.string().max(1024),
  cards: z.array(card).min(2, "El carrusel necesita al menos 2 tarjetas").max(10, "Máximo 10 tarjetas"),
});

export type CarouselInput = z.infer<typeof carouselInputSchema>;

/** Valida el input y que cada assetId sea de la org. */
export async function validateCarouselInput(
  db: DB,
  orgId: string,
  input: unknown,
): Promise<{ ok: true; data: CarouselInput } | { ok: false; error: string }> {
  const parsed = carouselInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  const ids = [...new Set(parsed.data.cards.map((c) => c.assetId))];
  const owned = await db
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.orgId, orgId), inArray(mediaAssets.id, ids)));
  if (owned.length !== ids.length) {
    return { ok: false, error: "Alguna imagen o video no es válida. Sube los archivos de nuevo." };
  }
  return { ok: true, data: parsed.data };
}
