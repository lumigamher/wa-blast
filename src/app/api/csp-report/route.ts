import { NextResponse } from "next/server";
import { cupoDeLog } from "@/lib/security/csp-report-limit";

/**
 * Recibe los reportes de la CSP en modo reporte (CF-11) y los deja en el log del
 * servicio (journalctl -u wa-blast | grep csp-report). Es público: el navegador
 * los manda sin sesión. Tope de tamaño y solo los campos útiles, recortados.
 */
const MAX_BYTES = 16 * 1024;

function recortar(v: unknown, max = 200): string {
  return String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").slice(0, max);
}

export async function POST(req: Request): Promise<Response> {
  if (!cupoDeLog()) return new NextResponse(null, { status: 204 });
  const largo = Number(req.headers.get("content-length") ?? 0);
  if (largo > MAX_BYTES) return new NextResponse(null, { status: 413 });
  let texto = "";
  try {
    texto = await req.text();
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  if (texto.length > MAX_BYTES) return new NextResponse(null, { status: 413 });
  try {
    const cuerpo = JSON.parse(texto) as Record<string, unknown>;
    // report-uri manda { "csp-report": {...} }; Reporting API manda [{ body: {...} }].
    const lista = Array.isArray(cuerpo) ? cuerpo : [cuerpo];
    for (const [i, item] of lista.slice(0, 10).entries()) {
      // El primero ya tomó cupo al entrar; los demás del mismo lote también cuentan.
      if (i > 0 && !cupoDeLog()) break;
      const r = ((item as Record<string, unknown>)["csp-report"] ?? (item as Record<string, unknown>).body ?? item) as Record<string, unknown>;
      console.warn(
        "[csp-report]",
        JSON.stringify({
          directiva: recortar(r["effective-directive"] ?? r["violated-directive"] ?? r.effectiveDirective, 60),
          bloqueado: recortar(r["blocked-uri"] ?? r.blockedURL),
          pagina: recortar(r["document-uri"] ?? r.documentURL),
          fuente: recortar(r["source-file"] ?? r.sourceFile),
        }),
      );
    }
  } catch {
    // Reporte mal formado: se ignora.
  }
  return new NextResponse(null, { status: 204 });
}
