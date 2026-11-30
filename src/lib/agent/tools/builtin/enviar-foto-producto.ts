import { assertPublicUrl } from "@/lib/security/assert-public-url";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { getCatalogConfig } from "../../integrations/catalog/config";
import { getCatalogProvider } from "../../integrations/catalog/index";
import { uploadMedia, sendMedia } from "@/lib/meta/client";
import { recipientFrom } from "@/lib/meta/recipient";
import { getOrgSettings } from "@/lib/org/settings";
import { getMediaAsset } from "@/lib/media/store";
import { conversations } from "@/lib/db/schema";
import { toJpeg, isWhatsAppImageMime } from "@/lib/media/transcode";
import type { AgentTool } from "../types";
import { recordOutboundMedia } from "./_record-outbound";
import type { ProductVariant } from "../../integrations/catalog/types";
import { colorParecido } from "../../catalog/colores";

const schema = z.object({
  productId: z.string().optional(),
  query: z.string().optional(),
  variantId: z.string().optional(),
  variantLabel: z.string().optional(),
});

function normalizar(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Encuentra la variante que pidió el modelo: por id, por nombre exacto, por
 * nombre contenido ("borgona" → "Borgoña"), y por último por color común
 * ("lila" → la variante cuyo colorParecido dice lila).
 */
export function elegirVariante(
  variants: ProductVariant[],
  pedido: { variantId?: string; variantLabel?: string },
): ProductVariant | null {
  if (pedido.variantId) {
    const v = variants.find((x) => x.id === pedido.variantId);
    if (v) return v;
  }
  const buscado = pedido.variantLabel ? normalizar(pedido.variantLabel) : "";
  if (!buscado) return null;
  const conNombre = variants.map((v) => ({ v, n: normalizar(v.label) }));
  const exacta = conNombre.find((x) => x.n === buscado);
  if (exacta) return exacta.v;
  const contenida = conNombre.find((x) => x.n && (x.n.includes(buscado) || buscado.includes(x.n)));
  if (contenida) return contenida.v;
  const porColor = variants.find((v) => {
    const parecido = colorParecido(v.label);
    return parecido ? normalizar(parecido).includes(buscado) : false;
  });
  return porColor ?? null;
}

/** Construye la caption de la imagen con nombre, variante, precio y descripción. */
export function buildCaption(
  p: { name: string; priceCop: number; description?: string | null },
  variantLabel?: string,
): string {
  const price = `$${p.priceCop.toLocaleString("es-CO")}`;
  const head = `${p.name}${variantLabel ? ` — ${variantLabel}` : ""} · ${price}`;
  const desc = (p.description ?? "").trim();
  const full = desc ? `${head}\n\n${desc}` : head;
  // WhatsApp caption limit is 1024 characters
  return full.length > 1024 ? full.slice(0, 1021) + "…" : full;
}

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

async function fetchImageBytes(
  db: DB,
  orgId: string,
  url: string,
): Promise<{ bytes: ArrayBuffer; mime: string } | null> {
  // Check if it's a local media asset URL
  const mediaMatch = url.match(/^\/api\/inbox\/media\/(media_[^/?]+)/);
  if (mediaMatch) {
    const mediaAssetId = mediaMatch[1];
    const asset = await getMediaAsset(db, mediaAssetId);
    if (!asset || asset.orgId !== orgId) {
      return null;
    }
    try {
      const buf = await readFile(asset.path);
      const bytes = buf.buffer.slice(
        buf.byteOffset,
        buf.byteOffset + buf.byteLength,
      ) as ArrayBuffer;
      return { bytes, mime: asset.mime };
    } catch {
      return null;
    }
  }

  // Fetch from external URL
  try {
    await assertPublicUrl(url);
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    if (Number(res.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) return null;
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > MAX_IMAGE_BYTES) return null;
    const mime = res.headers.get("content-type") ?? "image/jpeg";
    return { bytes, mime };
  } catch {
    return null;
  }
}

/**
 * Resuelve el producto y la foto que se enviaría. Lo usa la herramienta real y
 * el simulador del agente (que muestra la foto sin mandarla por WhatsApp).
 */
export async function resolverFotoProducto(
  args: unknown,
  ctx: { db: DB; orgId: string },
): Promise<
  | { product: { name: string; priceCop: number; description?: string | null }; url: string; caption: string }
  | { error: string }
> {
  const { productId, query, variantId, variantLabel } = schema.parse(args);

  // 1. Load catalog config
  const cfg = await getCatalogConfig(ctx.db, ctx.orgId);
  if (!cfg) {
    return { error: "Catálogo no configurado" };
  }

  const provider = getCatalogProvider({
    provider: cfg.provider,
    db: ctx.db,
    orgId: ctx.orgId,
    credentials: cfg.credentials,
    config: cfg.config,
  });

  // 2. Resolve product
  let product;
  if (productId) {
    product = await provider.get(productId);
  } else if (query) {
    const results = await provider.search({ query, limit: 1 });
    product = results[0] ?? null;
  } else {
    return { error: "Indica el producto" };
  }

  if (!product) {
    return { error: "Producto no encontrado" };
  }

  // 3. Pick image
  if (!product.images || product.images.length === 0) {
    return { error: "El producto no tiene fotos" };
  }

  let selectedImage = product.images[0];
  let variante: ProductVariant | null = null;

  // Producto sin variantes: se manda la foto general (el pie igual nombra lo pedido).
  if ((variantId || variantLabel) && product.variants?.length) {
    variante = elegirVariante(product.variants, { variantId, variantLabel });
    if (!variante) {
      // Mandar la foto general con el pie de otro color confunde al cliente:
      // mejor que el modelo reintente con el nombre real de la variante.
      const nombres = product.variants.map((v) => v.label).filter(Boolean).join(", ");
      return {
        error: nombres
          ? `No encontré la variante «${variantLabel ?? variantId}». Las variantes son: ${nombres}. Pasa el variantId o el nombre exacto.`
          : `«${product.name}» no tiene variantes de color ni talla: manda la foto sin variante.`,
      };
    }
    const id = variante.id;
    const fotoVariante = product.images.find((img) => img.variantId === id || img.variantIds?.includes(id));
    if (fotoVariante) selectedImage = fotoVariante;
  }

  const pie = variante
    ? buildCaption({ ...product, priceCop: variante.priceCop }, variante.label || variantLabel)
    : buildCaption(product, variantLabel);
  return { product, url: selectedImage.url, caption: pie };
}

export const enviarFotoProducto: AgentTool = {
  name: "enviar_foto_producto",
  description:
    "Envía al cliente la foto de un producto o de una variante (color, capacidad, talla) por WhatsApp, con su precio. Si el cliente habla de un color o variante, pasa SIEMPRE el variantId que dio buscar_producto (o su nombre exacto): así llega la foto de ese color y no la general.",
  paramsSchema: schema,
  jsonSchema: {
    type: "object",
    properties: {
      productId: { type: "string", description: "ID del producto (opcional si hay query)" },
      query: { type: "string", description: "Nombre del producto a buscar (opcional si hay productId)" },
      variantId: { type: "string", description: "ID de la variante que dio buscar_producto (lo más seguro)" },
      variantLabel: { type: "string", description: "Nombre exacto de la variante como viene en el catálogo (ej: 'Borgoña', 'Talla L')" },
    },
  },
  escalates: false,
  async run(args, ctx) {
    const foto = await resolverFotoProducto(args, ctx);
    if ("error" in foto) return { ok: false, error: foto.error };
    const { url, caption } = foto;

    // 4. Fetch image bytes
    const imageBytesResult = await fetchImageBytes(ctx.db, ctx.orgId, url);
    if (!imageBytesResult) {
      return { ok: false, error: "No pude obtener la imagen" };
    }
    let { bytes, mime } = imageBytesResult;

    // 4a. Convert to JPEG if not JPEG/PNG (WhatsApp doesn't deliver WebP as image)
    if (!isWhatsAppImageMime(mime)) {
      try {
        bytes = (await toJpeg(bytes)).buffer as ArrayBuffer;
        mime = "image/jpeg";
      } catch {
        return { ok: false, error: "No pude preparar la imagen" };
      }
    }

    // 5. Load settings and get conversation phone
    const settings = await getOrgSettings(ctx.db, ctx.orgId);

    const [convRow] = await ctx.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, ctx.conversationId));
    if (!convRow) {
      return { ok: false, error: "Conversación sin teléfono" };
    }

    // 6. Upload media to Meta
    const uploadResult = await uploadMedia(settings, { bytes, mime });
    if ("error" in uploadResult) {
      return { ok: false, error: uploadResult.error.message };
    }

    // 7. Send media with caption including product info
    const sendResult = await sendMedia(settings, {
      to: recipientFrom(convRow),
      kind: "image",
      mediaId: uploadResult.mediaId,
      caption,
    });
    if ("error" in sendResult) {
      return { ok: false, error: sendResult.error.message };
    }

    await recordOutboundMedia(ctx.db, {
      orgId: ctx.orgId,
      conversationId: ctx.conversationId,
      wamid: sendResult.wamid,
      bytes,
      mime,
      kind: "image",
      caption,
    });

    return { ok: true, data: { enviado: true } };
  },
};
