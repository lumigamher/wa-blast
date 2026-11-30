/**
 * Content-Security-Policy de la app. Va en modo reporte (CF-11): no bloquea
 * nada, solo avisa a /api/csp-report lo que bloquearía. Cuando el registro
 * quede limpio unos días, se pasa a `Content-Security-Policy` de verdad.
 *
 * 'unsafe-inline' en scripts y estilos: Next mete scripts en línea para
 * hidratar y no usamos nonce todavía.
 */
export const CSP_REPORT_PATH = "/api/csp-report";

export const CSP_DIRECTIVES: Record<string, string[]> = {
  "default-src": ["'self'"],
  "script-src": ["'self'", "'unsafe-inline'"],
  "style-src": ["'self'", "'unsafe-inline'"],
  // Fotos de producto de la tienda y avatares externos (dicebear).
  "img-src": ["'self'", "data:", "blob:", "https:"],
  "media-src": ["'self'", "blob:", "data:"],
  "font-src": ["'self'", "data:"],
  "connect-src": ["'self'"],
  "worker-src": ["'self'", "blob:"],
  "frame-src": ["'self'"],
  "frame-ancestors": ["'self'"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
};

export function buildCsp(): string {
  return [
    ...Object.entries(CSP_DIRECTIVES).map(([k, v]) => `${k} ${v.join(" ")}`),
    `report-uri ${CSP_REPORT_PATH}`,
  ].join("; ");
}
