"use server";

import { randomBytes } from "node:crypto";
import { getOrgSettings, stampMetaVerified } from "@/lib/org/settings";
import { db } from "@/lib/db/client";
import { organizationSettings } from "@/lib/db/schema";
import { credsFromSettings, getPhoneHealth } from "@/lib/meta/graph";
import { sendTemplate } from "@/lib/meta/client";
import { getOnboardingStatus, type OnboardingStatus } from "@/lib/onboarding/status";
import { requireOrg, requireOrgAdmin } from "@/lib/auth/session";
import { userSafeMessage } from "@/lib/auth/safe-error";
import { env } from "@/lib/env";
import { normalizePhone } from "@/lib/contacts/phone";
import { eq } from "drizzle-orm";

const TEST_MESSAGE_MIN_INTERVAL_MS = 2 * 60 * 1000; // 2 minutes

export async function verifyMetaConnectionAction(): Promise<
  { ok: true; phone: string; name: string; quality: string } | { ok: false; message: string }
> {
  try {
    const auth = await requireOrgAdmin();
    if (!auth.ok) return { ok: false, message: auth.error };
    const { orgId } = auth;
    const creds = credsFromSettings(await getOrgSettings(db, orgId));

    if (!creds) {
      return { ok: false, message: "Primero guarda las credenciales." };
    }

    const health = await getPhoneHealth(creds);
    await stampMetaVerified(db, orgId);

    return {
      ok: true,
      phone: health.display_phone_number,
      name: health.verified_name || "Sin nombre verificado",
      quality: health.quality_rating || "Sin calificación",
    };
  } catch (error) {
    return {
      ok: false,
      message: userSafeMessage(error, "No se pudo verificar la conexión. Intenta de nuevo.", "verifyMetaConnection"),
    };
  }
}

export async function sendTestMessageAction(
  formData: FormData,
): Promise<{ ok: boolean; message: string }> {
  try {
    const auth = await requireOrgAdmin();
    if (!auth.ok) return { ok: false, message: auth.error };
    const { orgId } = auth;
    const settings = await getOrgSettings(db, orgId);
    const phone = String(formData.get("phone") ?? "");

    // Validate E.164 format
    const defaultCountry = settings.defaultCountry || "CO";
    const normalizedPhone = normalizePhone(phone, defaultCountry);
    if (!normalizedPhone) {
      return {
        ok: false,
        message: "Número de teléfono inválido. Usa formato E.164 (+57...).",
      };
    }

    // Check anti-spam: <2 minutes since last test
    if (settings.testMessageSentAt) {
      const timeSinceLastTest = Date.now() - settings.testMessageSentAt.getTime();
      if (timeSinceLastTest < TEST_MESSAGE_MIN_INTERVAL_MS) {
        return {
          ok: false,
          message: "Espera un momento antes de reenviar.",
        };
      }
    }

    // Send template
    const result = await sendTemplate(settings, {
      to: normalizedPhone,
      templateName: "hello_world",
      language: "en_US",
      components: [],
    });

    if ("error" in result) {
      return {
        ok: false,
        message: userSafeMessage(new Error(result.error.message), "Meta no pudo enviar el mensaje de prueba. Revisa el número y tus credenciales.", "sendTestMessage"),
      };
    }

    // Stamp testMessageSentAt
    await db
      .update(organizationSettings)
      .set({
        testMessageSentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(organizationSettings.orgId, orgId));

    return {
      ok: true,
      message: "Revisa tu WhatsApp",
    };
  } catch (error) {
    return { ok: false, message: userSafeMessage(error, "No se pudo enviar el mensaje de prueba. Intenta de nuevo.", "sendTestMessage") };
  }
}

export async function getOnboardingStatusAction(): Promise<OnboardingStatus> {
  const { orgId } = await requireOrg();
  return getOnboardingStatus(db, orgId);
}

export async function ensureVerifyTokenAction(): Promise<{ url: string; token: string }> {
  const auth = await requireOrgAdmin();
  if (!auth.ok) throw new Error(auth.error);
  const { orgId } = auth;
  const settings = await getOrgSettings(db, orgId);

  let token = settings.metaVerifyToken;
  if (!token) {
    token = randomBytes(16).toString("hex");
    await db
      .update(organizationSettings)
      .set({
        metaVerifyToken: token,
        updatedAt: new Date(),
      })
      .where(eq(organizationSettings.orgId, orgId));
  }

  const baseUrl = env.PUBLIC_BASE_URL ?? env.BETTER_AUTH_URL;
  const url = `${baseUrl}/api/webhook/meta`;

  return { url, token };
}
