/**
 * Parámetros de una plantilla estándar: valores por defecto, nombre del contacto en las
 * variables que lo piden, y los valores propios de la fila (Excel) por encima de todo.
 */
export function buildStandardParams(
  data: { defaultParams?: Record<string, string>; nameVars?: string[] },
  contactName: string | null | undefined,
  rowParams: Record<string, string> = {},
): Record<string, string> {
  const out: Record<string, string> = { ...(data.defaultParams ?? {}) };
  const nombre = contactName?.trim();
  if (nombre) for (const k of data.nameVars ?? []) out[k] = nombre;
  for (const [k, v] of Object.entries(rowParams)) if (v?.trim()) out[k] = v;
  return out;
}

export function missingVarKey(params: Record<string, string>, required: string[]): string | null {
  for (const k of required) if (!params[k]?.trim()) return k;
  return null;
}
