/**
 * Clasifica un error del proveedor LLM: transitorio (vale reintentar el turno)
 * o permanente (401/403/400/404: reintentar solo repite el fallo).
 */
export function statusDeError(e: unknown): number | null {
  const s = (e as { status?: unknown })?.status;
  if (typeof s === "number") return s;
  // Gemini lanza `Gemini 429: ...`; el SDK de Anthropic/OpenAI pone `status`.
  const m = e instanceof Error ? e.message.match(/^(?:Gemini|HTTP)\s+(\d{3})\b/) : null;
  return m ? Number(m[1]) : null;
}

export function esErrorTransitorio(e: unknown): boolean {
  const status = statusDeError(e);
  if (status != null) return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
  const name = e instanceof Error ? e.name : "";
  const msg = e instanceof Error ? e.message : String(e ?? "");
  if (/Timeout|AbortError|APIConnection/i.test(name)) return true;
  return /timeout|timed out|fetch failed|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|overloaded|rate.?limit/i.test(msg);
}
