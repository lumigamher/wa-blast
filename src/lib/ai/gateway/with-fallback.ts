import type { LlmProvider } from "@/lib/agent/providers/types";

/**
 * Los modelos gratuitos de OpenRouter tienen cupo duro (20 req/min y 50–1.000
 * req/día según los créditos comprados). Cuando se agota, la conversación del
 * cliente se quedaría sin respuesta. Este envoltorio reintenta UNA vez con un
 * modelo de respaldo de pago ante fallas transitorias.
 *
 * No reintenta ante 4xx de la petición (400 mal formada, 401/403 key inválida):
 * el respaldo fallaría por lo mismo y solo gastaríamos tiempo y créditos.
 */
function isTransient(e: unknown): boolean {
  const status = (e as { status?: number })?.status;
  if (status == null) return true; // red caída / timeout
  // 404 "Provider returned error": OpenRouter saca de circulación el proveedor
  // upstream de un modelo :free cuando se satura. También cubre un id de modelo
  // que dejó de existir — en ambos casos, cambiar de modelo es la salida.
  return status === 404 || status === 429 || status >= 500;
}

export function withFallbackModel(provider: LlmProvider, fallbackModel: string | null): LlmProvider {
  if (!fallbackModel) return provider;
  return {
    async chat(input) {
      try {
        return await provider.chat(input);
      } catch (e) {
        if (!isTransient(e)) throw e;
        return provider.chat({ ...input, model: fallbackModel });
      }
    },
    chatRespaldo: (input) => provider.chat({ ...input, model: fallbackModel }),
  };
}

/**
 * Respaldo en OTRO proveedor (p. ej. OpenAI cuando el principal es Claude). Aquí
 * cualquier error del principal pasa al respaldo, también los 4xx: una llave
 * vencida, un parámetro que el modelo dejó de aceptar o una cuenta sin saldo en
 * el principal no afectan al otro proveedor. Si el respaldo también falla, se
 * lanza el error del respaldo y turn.ts decide (reintento por la cola o persona).
 */
export function withFallbackProvider(
  principal: LlmProvider,
  respaldo: LlmProvider,
  fallbackModel: string,
  nombreRespaldo: string,
): LlmProvider {
  const usarRespaldo = (input: Parameters<LlmProvider["chat"]>[0]) =>
    respaldo.chat({ ...input, model: fallbackModel });
  return {
    async chat(input) {
      try {
        return await principal.chat(input);
      } catch (e) {
        const status = (e as { status?: number })?.status;
        console.warn(`[ai-gateway] principal falló (${status ?? "sin status"}); se usa ${nombreRespaldo}/${fallbackModel}`);
        return usarRespaldo(input);
      }
    },
    chatRespaldo: usarRespaldo,
  };
}
