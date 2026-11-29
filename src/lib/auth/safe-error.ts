import { MetaApiError } from "@/lib/meta/graph";

/**
 * Mensaje apto para mostrar al usuario a partir de un error cualquiera. Solo los
 * errores de dominio tipados (Meta) dejan pasar su detalle; el resto (SQLite,
 * descifrado, red, bugs) se registra en el servidor y se reemplaza por `fallback`
 * para no filtrar internos.
 */
export function userSafeMessage(e: unknown, fallback: string, context = "action"): string {
  console.error(`[${context}]`, e);
  if (e instanceof MetaApiError) {
    if (e.code === 190 || e.code === 401) {
      return "Meta rechazó el token. Verifica que sea el token permanente del System User.";
    }
    return `Meta respondió: ${e.message}`;
  }
  return fallback;
}
