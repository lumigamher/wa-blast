// Sin dependencias de Node: lo importan componentes de cliente (Configuración › IA).

export type ListedModel = {
  id: string;
  label: string;
  hint?: string;
  cost?: "económico" | "equilibrado" | "premium";
  recommended?: boolean;
  /** Solo OpenRouter: el modelo no cobra por tokens (variante `:free`). */
  free?: boolean;
  contextLength?: number;
};

/** "1M tokens" / "262K tokens" — para mostrar el contexto sin ruido. */
export function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 1_000_000)}M tokens`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K tokens`;
  return `${tokens} tokens`;
}
