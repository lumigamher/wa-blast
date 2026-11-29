import { z } from "zod";

const MIN_SECRET = 10;

const secretField = z
  .string()
  .trim()
  .optional()
  .default("")
  .refine((v) => v === "" || v.length >= MIN_SECRET, { message: "invalid" });

const schema = z.object({
  metaPhoneId: z.string().trim().min(1),
  metaWabaId: z.string().trim().min(1),
  metaAppId: z.string().trim().min(1),
  metaAccessToken: secretField,
  metaAppSecret: secretField,
});

export type MetaCredsInput = z.infer<typeof schema>;

/**
 * Valida el formulario de credenciales de Meta. Token y secret vacíos significan
 * «conservar el que ya está guardado»: solo son obligatorios si todavía no hay uno.
 */
export function parseMetaCredsForm(
  raw: Record<string, unknown>,
  existing: { hasToken: boolean; hasSecret: boolean },
): { ok: true; data: MetaCredsInput } | { ok: false; message: string } {
  const r = schema.safeParse(raw);
  if (!r.success) {
    return {
      ok: false,
      message: "Revisa los campos: los IDs son obligatorios y el token y el secret, si los cambias, deben ser válidos.",
    };
  }
  if (!r.data.metaAccessToken && !existing.hasToken) {
    return { ok: false, message: "Falta el Access Token: pégalo para guardar las credenciales." };
  }
  if (!r.data.metaAppSecret && !existing.hasSecret) {
    return { ok: false, message: "Falta el App Secret: pégalo para guardar las credenciales." };
  }
  return { ok: true, data: r.data };
}
