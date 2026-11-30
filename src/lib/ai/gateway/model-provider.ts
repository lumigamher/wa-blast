import type { GatewayProvider } from "./config";

export const NOMBRE_PROVEEDOR: Record<GatewayProvider, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  openrouter: "OpenRouter",
  custom: "un proveedor compatible",
};

/**
 * Forma del id de modelo de cada proveedor. Un id de otro proveedor (por ejemplo
 * `nvidia/…:free` de OpenRouter con Anthropic) responde «modelo no encontrado» y
 * el agente se queda mudo, así que no se deja guardar ni usar cruzado.
 */
const FORMA: Record<Exclude<GatewayProvider, "custom">, RegExp> = {
  openai: /^(gpt-|chatgpt-|o\d|ft:gpt-)/i,
  anthropic: /^claude-/i,
  google: /^(models\/)?(gemini-|gemma-)/i,
  // OpenRouter siempre es «empresa/modelo» (con variantes como `:free`).
  openrouter: /^[^/\s]+\/\S+$/,
};

/** Señales inequívocas de que el id es de OTRO proveedor (para no frenar ids raros pero válidos). */
const AJENO: Record<Exclude<GatewayProvider, "custom">, RegExp> = {
  openai: /\/|^claude-|^gemini-/i,
  anthropic: /\/|^(gpt-|chatgpt-|o\d|gemini-)/i,
  google: /^(?!models\/)[^/]*\/|^(claude-|gpt-|chatgpt-|o\d)/i,
  openrouter: /^[^/]+$/,
};

/** ¿El id es un modelo de ese proveedor? Con un proveedor compatible propio vale cualquiera. */
export function modeloDelProveedor(provider: GatewayProvider, modelo: string): boolean {
  const id = modelo.trim();
  if (!id) return false;
  return provider === "custom" || FORMA[provider].test(id);
}

/**
 * Al responder solo se frena lo claramente cruzado (un `empresa/modelo` con
 * Anthropic, un `claude-…` con OpenAI): un id raro pero válido escrito a mano no
 * debe dejar mudo al agente. Al guardar se usa la regla estricta.
 */
export function modeloClaramenteAjeno(provider: GatewayProvider, modelo: string): boolean {
  const id = modelo.trim();
  return provider !== "custom" && !!id && AJENO[provider].test(id);
}

/** Mensaje para el usuario si el modelo (o el de respaldo) no es del proveedor; null si todo cuadra. */
export function errorModeloCruzado(
  provider: GatewayProvider,
  modelo: string,
  respaldo?: string | null,
  opts: { soloClaramenteAjeno?: boolean } = {},
): string | null {
  const nombre = NOMBRE_PROVEEDOR[provider];
  const malo = (id: string) => (opts.soloClaramenteAjeno ? modeloClaramenteAjeno(provider, id) : !modeloDelProveedor(provider, id));
  if (malo(modelo)) {
    return `El modelo «${modelo.trim() || "(vacío)"}» no es de ${nombre}. Elige uno de la lista de ${nombre}.`;
  }
  if (respaldo?.trim() && malo(respaldo)) {
    return `El modelo de respaldo «${respaldo.trim()}» no es de ${nombre}. Elige uno de ${nombre} o déjalo vacío.`;
  }
  return null;
}

/**
 * Valida principal y respaldo, cada uno contra su propio proveedor
 * (fallbackProvider null = el mismo del principal).
 */
export function errorRespaldo(
  provider: GatewayProvider,
  modelo: string,
  fallbackProvider: GatewayProvider | null,
  fallbackModel: string | null,
  opts: { soloClaramenteAjeno?: boolean } = {},
): string | null {
  const principal = errorModeloCruzado(provider, modelo, null, opts);
  if (principal) return principal;
  if (!fallbackModel?.trim()) return null;
  const prov = fallbackProvider ?? provider;
  const err = errorModeloCruzado(prov, fallbackModel, null, opts);
  return err ? err.replace("El modelo", "El modelo de respaldo") : null;
}

