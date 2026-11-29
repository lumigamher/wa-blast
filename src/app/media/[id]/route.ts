import { db } from "@/lib/db/client";
import { getMediaAsset } from "@/lib/media/store";
import { serveMediaFile } from "@/lib/media/serve-file";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const asset = await getMediaAsset(db, id);
  if (!asset) return new Response("Not found", { status: 404 });
  try {
    return await serveMediaFile(req, {
      path: asset.path,
      mime: asset.mime,
      cacheControl: "public, max-age=31536000, immutable",
    });
  } catch {
    return new Response("Gone", { status: 410 });
  }
}
