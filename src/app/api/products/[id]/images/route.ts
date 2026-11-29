import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { requireOrg } from "@/lib/auth/session";
import { checkModuleGate } from "@/lib/billing/access";
import { db } from "@/lib/db/client";
import { productVariants, products } from "@/lib/db/schema";
import { matchesMagicBytes } from "@/lib/media/magic-bytes";
import { saveMediaAsset } from "@/lib/media/store";
import { addImageUpload } from "@/lib/agent/catalog/images";

const MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;

/** Tipo real según los primeros bytes (no el que declara el cliente). */
function detectImageMime(head: Uint8Array): (typeof IMAGE_MIMES)[number] | null {
  const riff = head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46;
  for (const mime of IMAGE_MIMES) {
    if (mime === "image/webp" && !riff) continue;
    if (matchesMagicBytes(mime, head)) return mime;
  }
  return null;
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id: productId } = await params;
  const { orgId } = await requireOrg();
  if (!(await checkModuleGate(db, orgId, "agente"))) {
    return NextResponse.json({ error: "Tu plan no incluye el agente IA." }, { status: 403 });
  }

  // Validate that product belongs to org
  const [prod] = await db
    .select()
    .from(products)
    .where(and(eq(products.id, productId), eq(products.orgId, orgId)));
  if (!prod) return NextResponse.json({ error: "Producto no encontrado" }, { status: 404 });

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "Falta el archivo" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "Archivo muy grande (máx 5MB)" }, { status: 413 });

  const label = (form.get("label") as string | null) ?? null;
  const variantId = ((form.get("variantId") as string | null) ?? "") || null;

  // La variante debe ser de este producto y de esta org (antes de guardar nada).
  if (variantId) {
    const [v] = await db
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(and(eq(productVariants.id, variantId), eq(productVariants.orgId, orgId), eq(productVariants.productId, productId)));
    if (!v) return NextResponse.json({ error: "Variante no encontrada" }, { status: 400 });
  }

  const bytes = await file.arrayBuffer();
  const mime = detectImageMime(new Uint8Array(bytes.slice(0, 16)));
  if (!mime) {
    return NextResponse.json({ error: "Solo se aceptan imágenes JPG, PNG o WebP" }, { status: 415 });
  }

  const asset = await saveMediaAsset(db, { orgId, bytes, mime, kind: "image" });
  await addImageUpload(db, orgId, productId, {
    mediaAssetId: asset.id,
    label,
    variantId,
  });
  return NextResponse.json({ ok: true, id: asset.id });
}
