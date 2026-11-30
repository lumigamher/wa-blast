"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { requireOrgAdmin } from "@/lib/auth/session";
import { userSafeMessage } from "@/lib/auth/safe-error";
import { parseMetaCredsForm } from "@/lib/org/meta-creds-form";
import { MetaPhoneIdEnUso, getOrgSettings, saveForwardUrl, saveMetaCreds, saveOptoutKeywords, stampMetaVerified } from "@/lib/org/settings";
import { credsFromSettings, getPhoneHealth } from "@/lib/meta/graph";
import { validateForwardUrl } from "@/lib/security/validate-forward-url";
import { getCatalogConfig } from "@/lib/agent/integrations/catalog/config";
import { crearPlantillasFaltantes } from "@/lib/tienda/plantillas";
import { updateAgentConfig } from "@/lib/agent/admin";

export async function saveMetaCredsAction(formData: FormData): Promise<{ ok: boolean; message: string }> {
  try {
    const auth = await requireOrgAdmin();
    if (!auth.ok) return { ok: false, message: auth.error };
    const { orgId } = auth;
    // Token y secret nunca viajan al cliente: vacío = conservar el guardado.
    const current = await getOrgSettings(db, orgId);
    const parsed = parseMetaCredsForm(Object.fromEntries(formData), {
      hasToken: Boolean(current.metaAccessToken),
      hasSecret: Boolean(current.metaAppSecret),
    });
    if (!parsed.ok) return { ok: false, message: parsed.message };
    await saveMetaCreds(db, orgId, parsed.data);
    revalidatePath("/configuracion/meta");
    revalidatePath("/conectar");
    return { ok: true, message: "Credenciales de Meta guardadas." };
  } catch (e) {
    if (e instanceof MetaPhoneIdEnUso) return { ok: false, message: e.message };
    return { ok: false, message: userSafeMessage(e, "No se pudo guardar. Intenta de nuevo.", "saveMetaCreds") };
  }
}

export async function saveForwardUrlAction(formData: FormData): Promise<{ ok: boolean; message: string }> {
  try {
    const auth = await requireOrgAdmin();
    if (!auth.ok) return { ok: false, message: auth.error };
    const { orgId } = auth;
    const url = String(formData.get("forwardUrl") ?? "").trim();
    if (url) {
      const check = await validateForwardUrl(url);
      if (!check.ok) return { ok: false, message: check.error };
    }
    await saveForwardUrl(db, orgId, url || null);
    revalidatePath("/configuracion/meta");
    return { ok: true, message: "URL de reenvío guardada." };
  } catch (e) {
    return { ok: false, message: userSafeMessage(e, "No se pudo guardar. Intenta de nuevo.", "saveForwardUrl") };
  }
}

export async function saveOptoutKeywordsAction(formData: FormData): Promise<{ ok: boolean; message: string }> {
  try {
    const auth = await requireOrgAdmin();
    if (!auth.ok) return { ok: false, message: auth.error };
    const { orgId } = auth;
    const raw = String(formData.get("keywords") ?? "");
    const kw = raw
      .split(/[\n,]/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    await saveOptoutKeywords(db, orgId, kw);
    revalidatePath("/configuracion/meta");
    return { ok: true, message: "Palabras de baja guardadas." };
  } catch (e) {
    return { ok: false, message: userSafeMessage(e, "No se pudo guardar. Intenta de nuevo.", "saveOptoutKeywords") };
  }
}

export async function testConnectionAction(): Promise<
  { ok: true; phone: string; name: string; quality?: string; tier?: string } | { ok: false; error: string }
> {
  try {
    const auth = await requireOrgAdmin();
    if (!auth.ok) return { ok: false, error: auth.error };
    const { orgId } = auth;
    const creds = credsFromSettings(await getOrgSettings(db, orgId));
    if (!creds) return { ok: false, error: "Faltan credenciales. Guárdalas primero." };

    const health = await getPhoneHealth(creds);
    // Prueba exitosa: se sella para que el panel deje de pedir «Conexión probada».
    await stampMetaVerified(db, orgId);
    revalidatePath("/panel");
    return {
      ok: true,
      phone: health.display_phone_number,
      name: health.verified_name ?? "",
      quality: health.quality_rating ?? undefined,
      tier: health.messaging_limit_tier ?? undefined,
    };
  } catch (e) {
    return { ok: false, error: userSafeMessage(e, "No se pudo probar la conexión. Intenta de nuevo.", "testConnection") };
  }
}

export type CrearPlantillasTiendaResult =
  | { ok: true; creadas: string[]; errores: { nombre: string; error: string }[] }
  | { ok: false; error: string };

/** Crea en la WABA conectada las plantillas de la tienda que aún no existen. */
export async function crearPlantillasTiendaAction(): Promise<CrearPlantillasTiendaResult> {
  try {
    const auth = await requireOrgAdmin();
    if (!auth.ok) return { ok: false, error: auth.error };
    const { orgId } = auth;
    const catalogo = await getCatalogConfig(db, orgId);
    if (catalogo?.provider !== "medusa") return { ok: false, error: "Esta organización no usa la tienda Medusa" };
    const creds = credsFromSettings(await getOrgSettings(db, orgId));
    if (!creds) return { ok: false, error: "Faltan credenciales de Meta" };
    const r = await crearPlantillasFaltantes(creds);
    revalidatePath("/configuracion/meta");
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: userSafeMessage(e, "No se pudieron crear las plantillas. Intenta de nuevo.", "crearPlantillasTienda") };
  }
}

const recibosSchema = z
  .object({ readReceipts: z.boolean(), typingIndicator: z.boolean() })
  .partial()
  .strict();

/** Interruptores de lo que ve el cliente en WhatsApp: leído y «escribiendo…». */
export async function saveWhatsappRecibosAction(
  input: z.infer<typeof recibosSchema>,
): Promise<{ ok: boolean; message: string }> {
  try {
    const auth = await requireOrgAdmin();
    if (!auth.ok) return { ok: false, message: auth.error };
    const { orgId } = auth;
    const parsed = recibosSchema.safeParse(input);
    if (!parsed.success) return { ok: false, message: "Valor inválido" };
    await updateAgentConfig(db, orgId, parsed.data);
    revalidatePath("/configuracion/meta");
    return { ok: true, message: "Guardado" };
  } catch (e) {
    return { ok: false, message: userSafeMessage(e, "No se pudo guardar. Intenta de nuevo.", "saveWhatsappRecibos") };
  }
}
