// Códigos de error de Better Auth (error.code) -> español para el usuario.
const MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "Correo o contraseña incorrectos.",
  INVALID_PASSWORD: "La contraseña no es correcta.",
  INVALID_EMAIL: "Escribe un correo válido.",
  EMAIL_NOT_VERIFIED: "Tu correo aún no está verificado. Revisa tu bandeja o pide un nuevo enlace.",
  USER_NOT_FOUND: "Correo o contraseña incorrectos.",
  USER_ALREADY_EXISTS: "Ya existe una cuenta con ese correo.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "Ya existe una cuenta con ese correo.",
  PASSWORD_TOO_SHORT: "La contraseña es muy corta (mínimo 8 caracteres).",
  PASSWORD_TOO_LONG: "La contraseña es demasiado larga.",
  INVALID_TOKEN: "El enlace no es válido o ya venció. Pide uno nuevo.",
  TOKEN_EXPIRED: "El enlace venció. Pide uno nuevo.",
  EMAIL_ALREADY_VERIFIED: "Tu correo ya está verificado. Inicia sesión.",
  SESSION_EXPIRED: "Tu sesión venció. Inicia sesión de nuevo.",
  VALIDATION_ERROR: "Revisa los datos e intenta de nuevo.",
  SIGNUP_DISABLED: "El registro está cerrado. Solo se puede entrar con una invitación.",
  TOO_MANY_REQUESTS: "Demasiados intentos. Espera un momento e intenta de nuevo.",
};

export const EMAIL_NOT_VERIFIED_CODE = "EMAIL_NOT_VERIFIED";

/** Mensaje en español para un error de Better Auth; nunca devuelve texto en inglés crudo. */
export function authErrorMessage(
  error: { code?: string; status?: number; message?: string } | null | undefined,
  fallback: string,
): string {
  if (!error) return fallback;
  if (error.code && MESSAGES[error.code]) return MESSAGES[error.code];
  if (error.status === 429) return MESSAGES.TOO_MANY_REQUESTS;
  return fallback;
}
