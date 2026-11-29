import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { inboxMediaCache } from "@/lib/db/schema";
import { saveMediaAsset } from "@/lib/media/store";

export const MEDIA_DOWNLOAD_TIMEOUT_MS = 20_000;
export const MAX_INBOUND_MEDIA_BYTES = 25 * 1024 * 1024;
const GRAPH_META_TIMEOUT_MS = 15_000;

/** Descarga con timeout y tope de tamaño (content-length y bytes leídos). Falla suave: null. */
async function download(url: string, token: string): Promise<ArrayBuffer | null> {
  try {
    const r = await fetch(url, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(MEDIA_DOWNLOAD_TIMEOUT_MS),
    });
    if (!r.ok) return null;
    const declared = Number(r.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_INBOUND_MEDIA_BYTES) {
      await r.body?.cancel().catch(() => {});
      return null;
    }
    if (!r.body) return null;
    const reader = r.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_INBOUND_MEDIA_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    return out.buffer;
  } catch {
    return null;
  }
}

/**
 * Garantiza que un media de Meta esté descargado y cacheado localmente.
 * Devuelve el assetId o null si falla (best-effort).
 *
 * Meta ahora incluye el `url` del media directamente en el webhook; si se pasa
 * `directUrl` (fresco) se descarga directo, ahorrando el `GET /{mediaId}`. Si no
 * está o falla (p.ej. expiró), cae al endpoint clásico de metadata.
 */
export async function ensureInboundMedia(
  db: DB,
  p: {
    orgId: string;
    metaMediaId: string;
    accessToken: string | null | undefined;
    directUrl?: string | null;
    mime?: string | null;
  },
): Promise<string | null> {
  // Check if already cached for this org
  const cached = (await db.select().from(inboxMediaCache).where(eq(inboxMediaCache.metaMediaId, p.metaMediaId)))[0];
  if (cached && cached.orgId === p.orgId) {
    return cached.assetId;
  }

  // No access token = can't fetch
  if (!p.accessToken) {
    return null;
  }

  try {
    let bytes: ArrayBuffer | null = null;
    let mime = p.mime ?? "application/octet-stream";

    // 1) Url directo del webhook (rápido, sin llamada a Graph)
    if (p.directUrl) {
      bytes = await download(p.directUrl, p.accessToken);
    }

    // 2) Fallback: Graph GET /{mediaId} → { url, mime_type }
    if (!bytes) {
      const metaRes = await fetch(`https://graph.facebook.com/v22.0/${encodeURIComponent(p.metaMediaId)}`, {
        headers: { authorization: `Bearer ${p.accessToken}` },
        signal: AbortSignal.timeout(GRAPH_META_TIMEOUT_MS),
      });
      if (!metaRes.ok) return null;
      const meta = (await metaRes.json()) as { url: string; mime_type: string };
      bytes = await download(meta.url, p.accessToken);
      if (!bytes) return null;
      mime = meta.mime_type;
    }

    // Save to local storage
    const asset = await saveMediaAsset(db, { orgId: p.orgId, bytes, mime });

    // Cache the mapping
    await db
      .insert(inboxMediaCache)
      .values({
        metaMediaId: p.metaMediaId,
        orgId: p.orgId,
        assetId: asset.id,
        createdAt: new Date(),
      })
      .onConflictDoNothing();

    return asset.id;
  } catch {
    // Best-effort: log and return null
    return null;
  }
}
