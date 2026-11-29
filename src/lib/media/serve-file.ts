import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { mediaServeHeaders } from "./serve-headers";

export type ByteRange = { start: number; end: number };

/**
 * Interpreta un header Range de un solo tramo ("bytes=a-b", "bytes=a-", "bytes=-n").
 * null = sin Range utilizable (se sirve completo); "invalid" = no satisfacible (416).
 */
export function parseRange(header: string | null, size: number): ByteRange | "invalid" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null; // formato raro o multi-rango: se ignora y se sirve completo
  const [, a, b] = m;
  if (a === "" && b === "") return "invalid";
  if (size === 0) return "invalid";
  if (a === "") {
    const n = Number(b);
    if (n === 0) return "invalid";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(a);
  const end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  if (start >= size || end < start) return "invalid";
  return { start, end };
}

/**
 * Sirve un archivo del disco con soporte de Range (206/416), stream y content-length
 * siempre. Conserva los headers de seguridad de mediaServeHeaders. Lanza si el archivo no existe.
 */
export async function serveMediaFile(
  req: Request,
  file: { path: string; mime: string; cacheControl?: string },
): Promise<Response> {
  const { size } = await stat(file.path);
  const base = mediaServeHeaders(file.mime, size, file.cacheControl);
  base["accept-ranges"] = "bytes";
  const range = parseRange(req.headers.get("range"), size);

  if (range === "invalid") {
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes" } });
  }
  if (!range) {
    const body = Readable.toWeb(createReadStream(file.path)) as unknown as ReadableStream;
    return new Response(body, { status: 200, headers: base });
  }
  const headers = {
    ...base,
    "content-length": String(range.end - range.start + 1),
    "content-range": `bytes ${range.start}-${range.end}/${size}`,
  };
  const body = Readable.toWeb(createReadStream(file.path, { start: range.start, end: range.end })) as unknown as ReadableStream;
  return new Response(body, { status: 206, headers });
}
