import { explainMetaError } from "@/lib/meta/error-explain";

/** Etiqueta en español del estado de una campaña. "failed" = detenida (freno o sin suscripción). */
export const CAMPAIGN_STATUS_LABELS: Record<string, string> = {
  draft: "Programada",
  queued: "En cola",
  sending: "Enviando",
  done: "Terminada",
  cancelled: "Cancelada",
  failed: "Detenida",
};

export function campaignStatusLabel(status: string): string {
  return CAMPAIGN_STATUS_LABELS[status] ?? status;
}

export const RECIPIENT_STATUS_LABELS: Record<string, string> = {
  pending: "Pendiente",
  sending: "Enviando",
  sent: "Enviado",
  delivered: "Entregado",
  read: "Leído",
  failed: "Fallido",
  replied: "Respondió",
  skipped: "Sin enviar",
};

/**
 * Mensaje de error de un destinatario en lenguaje claro. Los textos propios de la app
 * (ya en español) se dejan tal cual; los de Meta se traducen.
 */
export function recipientErrorText(raw: string | null | undefined): string {
  if (!raw) return "";
  if (/^(El contacto|Envío|Falta|No se)/.test(raw)) return raw;
  return explainMetaError(raw);
}
