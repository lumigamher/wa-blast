import type { AgentConfig } from "./config";

export type ReadReceiptPrefs = Pick<AgentConfig, "readReceipts" | "typingIndicator">;

/**
 * Qué pedirle a Meta para un mensaje entrante, según los interruptores de la org.
 * `null` = no llamar a Meta.
 *
 * Meta no tiene typing suelto: el «escribiendo…» viaja en la misma llamada que
 * marca el mensaje como leído (`status: "read"` + `typing_indicator`). Por eso,
 * con el leído apagado tampoco se muestra el typing: mandarlo pondría las
 * palomitas azules que la org pidió no mostrar.
 *
 * Esto es solo lo que ve el cliente en WhatsApp. El contador de no leídos de la
 * bandeja (lo que ve el equipo) va aparte y no depende de esto.
 */
export function metaReadRequest(
  prefs: ReadReceiptPrefs,
  opts: { wantTyping: boolean },
): { typing: boolean } | null {
  if (!prefs.readReceipts) return null;
  return { typing: opts.wantTyping && prefs.typingIndicator };
}
