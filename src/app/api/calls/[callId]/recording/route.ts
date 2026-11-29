import { db } from "@/lib/db/client";
import { requireOrg } from "@/lib/auth/session";
import { getCallById, setRecordingMediaId } from "@/lib/calls/store";
import { deleteMediaAsset, saveMediaAsset } from "@/lib/media/store";

export const runtime = "nodejs";

export const MAX_RECORDING_BYTES = 50 * 1024 * 1024; // 50MB

/** Lee el cuerpo cortando en cuanto pasa el tope (no confía en el content-length). */
async function readCapped(req: Request, max: number): Promise<ArrayBuffer | "too_large"> {
  if (!req.body) return new ArrayBuffer(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return "too_large";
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
}

export async function POST(req: Request, { params }: { params: Promise<{ callId: string }> }) {
  const { callId } = await params;
  const { orgId } = await requireOrg();

  // Antes de leer nada: tamaño declarado.
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_RECORDING_BYTES) return new Response("too large", { status: 413 });

  const call = await getCallById(db, orgId, callId);
  if (!call) return new Response("not found", { status: 404 });
  // El audio solo existe si la llamada llegó a establecerse; una que sigue sonando no tiene grabación.
  if (call.status === "ringing") return new Response("call not finished", { status: 409 });

  const bytes = await readCapped(req, MAX_RECORDING_BYTES);
  if (bytes === "too_large") return new Response("too large", { status: 413 });
  if (bytes.byteLength === 0) return new Response("empty", { status: 400 });

  const previous = call.recordingMediaId;
  const asset = await saveMediaAsset(db, { orgId, bytes, mime: "audio/webm", kind: "audio" });
  await setRecordingMediaId(db, orgId, callId, asset.id);
  if (previous && previous !== asset.id) await deleteMediaAsset(db, orgId, previous);
  return Response.json({ ok: true, mediaId: asset.id });
}
