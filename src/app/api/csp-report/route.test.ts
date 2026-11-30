import { afterEach, describe, expect, it, vi } from "vitest";
import { reiniciarCupo } from "@/lib/security/csp-report-limit";
import { POST } from "./route";

afterEach(() => {
  vi.restoreAllMocks();
  reiniciarCupo();
});

function req(body: string, headers: Record<string, string> = {}) {
  return new Request("http://x/api/csp-report", { method: "POST", body, headers });
}

describe("POST /api/csp-report", () => {
  it("registra los campos útiles del reporte y responde 204", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(
      req(JSON.stringify({ "csp-report": { "violated-directive": "script-src", "blocked-uri": "https://malo.example/x.js", "document-uri": "https://whats.luladev.com/inbox" } })),
    );
    expect(res.status).toBe(204);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0][1])).toContain("malo.example");
  });

  it("rechaza cuerpos grandes y no se cae con basura", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await POST(req("x".repeat(20_000)))).status).toBe(413);
    expect((await POST(req("no es json"))).status).toBe(204);
  });

  it("con un bucle de reportes solo escribe 60 líneas por minuto", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cuerpo = JSON.stringify({ "csp-report": { "violated-directive": "img-src", "blocked-uri": "x" } });
    for (let i = 0; i < 200; i++) expect((await POST(req(cuerpo))).status).toBe(204);
    expect(spy).toHaveBeenCalledTimes(60);
  });
});
