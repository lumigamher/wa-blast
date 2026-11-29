import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseRange, serveMediaFile } from "./serve-file";

const dir = mkdtempSync(join(tmpdir(), "serve-file-"));
const path = join(dir, "v.mp4");
writeFileSync(path, Buffer.from("0123456789"));
const get = (range?: string) =>
  serveMediaFile(new Request("http://x/m", { headers: range ? { range } : {} }), { path, mime: "video/mp4", cacheControl: "private" });

describe("parseRange", () => {
  it("variantes válidas", () => {
    expect(parseRange("bytes=0-3", 10)).toEqual({ start: 0, end: 3 });
    expect(parseRange("bytes=4-", 10)).toEqual({ start: 4, end: 9 });
    expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange("bytes=8-99", 10)).toEqual({ start: 8, end: 9 });
  });
  it("inválidos y raros", () => {
    expect(parseRange("bytes=10-12", 10)).toBe("invalid");
    expect(parseRange("bytes=5-2", 10)).toBe("invalid");
    expect(parseRange("bytes=-", 10)).toBe("invalid");
    expect(parseRange("bytes=0-1,3-4", 10)).toBeNull();
    expect(parseRange(null, 10)).toBeNull();
  });
});

describe("serveMediaFile", () => {
  it("sin Range: 200 completo con content-length, accept-ranges y headers de seguridad", async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.headers.get("content-length")).toBe("10");
    expect(r.headers.get("accept-ranges")).toBe("bytes");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("content-security-policy")).toContain("sandbox");
    expect(await r.text()).toBe("0123456789");
  });
  it("Range: 206 con Content-Range y el tramo", async () => {
    const r = await get("bytes=2-4");
    expect(r.status).toBe(206);
    expect(r.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(r.headers.get("content-length")).toBe("3");
    expect(await r.text()).toBe("234");
  });
  it("Range fuera de rango: 416", async () => {
    const r = await get("bytes=50-60");
    expect(r.status).toBe(416);
    expect(r.headers.get("content-range")).toBe("bytes */10");
  });
});
