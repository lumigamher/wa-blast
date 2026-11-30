import { and, eq, ne } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import type { DB } from "@/lib/db/client";
import { organizationSettings } from "@/lib/db/schema";
import { decrypt, encrypt } from "@/lib/crypto/encrypt";

export type DecryptedSettings = {
  orgId: string;
  metaPhoneId: string | null;
  metaWabaId: string | null;
  metaAppId: string | null;
  metaAccessToken: string | null;
  metaAppSecret: string | null;
  metaVerifyToken: string | null;
  metaVerifiedAt: Date | null;
  webhookVerifiedAt: Date | null;
  testMessageSentAt: Date | null;
  forwardUrl: string | null;
  optoutKeywords: string[];
  rateLimitMps: number;
  defaultCountry: string;
};

/**
 * Descifra un campo; si el valor está corrupto o la clave cambió devuelve null y
 * deja el error en el log, en vez de tumbar el webhook o la bandeja de la org.
 */
function safeDecrypt(orgId: string, field: string, enc: string | null): string | null {
  if (!enc) return null;
  try {
    return decrypt(enc);
  } catch (e) {
    console.error(`[org-settings] no se pudo descifrar ${field} de la org ${orgId}:`, e);
    return null;
  }
}

export async function getOrgSettings(db: DB, orgId: string): Promise<DecryptedSettings> {
  const [row] = await db.select().from(organizationSettings).where(eq(organizationSettings.orgId, orgId));
  if (!row) throw new Error(`No settings for org ${orgId}`);
  return {
    orgId: row.orgId,
    metaPhoneId: row.metaPhoneId,
    metaWabaId: row.metaWabaId,
    metaAppId: row.metaAppId,
    metaAccessToken: safeDecrypt(orgId, "metaAccessToken", row.metaAccessTokenEnc),
    metaAppSecret: safeDecrypt(orgId, "metaAppSecret", row.metaAppSecretEnc),
    metaVerifyToken: row.metaVerifyToken,
    metaVerifiedAt: row.metaVerifiedAt,
    webhookVerifiedAt: row.webhookVerifiedAt,
    testMessageSentAt: row.testMessageSentAt,
    forwardUrl: row.forwardUrl,
    optoutKeywords: JSON.parse(row.optoutKeywords) as string[],
    rateLimitMps: row.rateLimitMps,
    defaultCountry: row.defaultCountry,
  };
}

/** Ese número de WhatsApp ya está conectado a otra organización. */
export class MetaPhoneIdEnUso extends Error {
  constructor() {
    super("Ese número de WhatsApp (Phone number ID) ya está conectado a otra organización.");
    this.name = "MetaPhoneIdEnUso";
  }
}

export async function saveMetaCreds(
  db: DB,
  orgId: string,
  input: {
    metaPhoneId: string;
    metaWabaId: string;
    metaAppId: string;
    /** Vacío o ausente = conservar el que ya está guardado. */
    metaAccessToken?: string;
    metaAppSecret?: string;
    metaVerifyToken?: string;
  },
) {
  const update: Record<string, unknown> = {
    metaPhoneId: input.metaPhoneId,
    metaWabaId: input.metaWabaId,
    metaAppId: input.metaAppId,
    metaVerifiedAt: null,
    updatedAt: new Date(),
  };
  if (input.metaAccessToken) update.metaAccessTokenEnc = encrypt(input.metaAccessToken);
  if (input.metaAppSecret) update.metaAppSecretEnc = encrypt(input.metaAppSecret);
  if (input.metaVerifyToken) {
    update.metaVerifyToken = input.metaVerifyToken;
  }
  const [otra] = await db
    .select({ orgId: organizationSettings.orgId })
    .from(organizationSettings)
    .where(and(eq(organizationSettings.metaPhoneId, input.metaPhoneId), ne(organizationSettings.orgId, orgId)))
    .limit(1);
  if (otra) throw new MetaPhoneIdEnUso();
  try {
    await db.update(organizationSettings).set(update).where(eq(organizationSettings.orgId, orgId));
  } catch (e) {
    // Carrera con otra org guardando el mismo número: lo frena el índice único.
    if ((e as { code?: string } | null)?.code === "SQLITE_CONSTRAINT_UNIQUE") throw new MetaPhoneIdEnUso();
    throw e;
  }
}

export async function saveForwardUrl(db: DB, orgId: string, url: string | null) {
  await db
    .update(organizationSettings)
    .set({ forwardUrl: url, updatedAt: new Date() })
    .where(eq(organizationSettings.orgId, orgId));
}

export async function saveOptoutKeywords(db: DB, orgId: string, keywords: string[]) {
  await db
    .update(organizationSettings)
    .set({ optoutKeywords: JSON.stringify(keywords), updatedAt: new Date() })
    .where(eq(organizationSettings.orgId, orgId));
}

export async function ensureVerifyToken(db: DB, orgId: string): Promise<string> {
  const row = (
    await db
      .select()
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId))
  )[0];
  if (row?.metaVerifyToken) return row.metaVerifyToken;
  const token = `lula_${randomBytes(8).toString("hex")}`;
  await db
    .update(organizationSettings)
    .set({ metaVerifyToken: token, updatedAt: new Date() })
    .where(eq(organizationSettings.orgId, orgId));
  return token;
}

/** Marca la conexión con Meta como probada con éxito (alimenta el checklist de onboarding). */
export async function stampMetaVerified(db: DB, orgId: string) {
  const now = new Date();
  await db
    .update(organizationSettings)
    .set({ metaVerifiedAt: now, updatedAt: now })
    .where(eq(organizationSettings.orgId, orgId));
}
