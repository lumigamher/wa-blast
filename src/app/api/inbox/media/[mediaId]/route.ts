import { requireOrg } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { getMediaAsset } from "@/lib/media/store";
import { getOrgSettings } from "@/lib/org/settings";
import { ensureInboundMedia } from "@/lib/media/inbound";
import { serveMediaFile } from "@/lib/media/serve-file";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE = "private, max-age=86400";
// IDs de media de Meta: solo dígitos. Nada de la URL se interpola en Graph sin validar.
const META_MEDIA_ID = /^\d{5,30}$/;

export async function GET(req: Request, { params }: { params: Promise<{ mediaId: string }> }) {
  const { mediaId } = await params;
  const { orgId } = await requireOrg();

  let assetId: string | null = null;
  if (mediaId.startsWith("media_")) {
    // Asset local (media saliente persistido)
    assetId = mediaId;
  } else {
    if (!META_MEDIA_ID.test(mediaId)) return new Response("Not found", { status: 404 });
    const settings = await getOrgSettings(db, orgId);
    assetId = await ensureInboundMedia(db, {
      orgId,
      metaMediaId: mediaId,
      accessToken: settings.metaAccessToken,
    });
  }
  if (!assetId) return new Response("Media no disponible", { status: 404 });

  const asset = await getMediaAsset(db, assetId);
  if (!asset || asset.orgId !== orgId) return new Response("Media no disponible", { status: 404 });
  try {
    return await serveMediaFile(req, { path: asset.path, mime: asset.mime, cacheControl: CACHE });
  } catch {
    return new Response("Media no disponible", { status: 404 });
  }
}
