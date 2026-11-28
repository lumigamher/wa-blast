import { eq } from "drizzle-orm";
import { decrypt, encrypt } from "@/lib/crypto/encrypt";
import type { DB } from "@/lib/db/client";
import { agentShipping } from "@/lib/db/schema";

export type ShippingConfig = {
  provider: "mipaquete" | "envia" | "manual";
  credentials: Record<string, string>;
  config: Record<string, unknown>;
};

export async function saveShippingConfig(
  db: DB,
  orgId: string,
  input: ShippingConfig
): Promise<void> {
  const now = new Date();
  const hasCreds = Object.keys(input.credentials).length > 0;
  const credentialsEnc = hasCreds ? encrypt(JSON.stringify(input.credentials)) : null;
  const configJson = JSON.stringify(input.config ?? {});
  // En update: solo sobrescribe las credenciales cuando se proveen; si vienen vacías,
  // CONSERVA la API key existente (el panel envía creds vacías al editar otros campos).
  // Pero la llave de un proveedor nunca se le manda a otro: al cambiar de proveedor sin
  // llave nueva, la vieja se borra.
  const actual = (await db.select({ provider: agentShipping.provider }).from(agentShipping).where(eq(agentShipping.orgId, orgId)))[0];
  const setOnUpdate: Record<string, unknown> = {
    provider: input.provider,
    configJson,
    updatedAt: now,
  };
  if (hasCreds || (actual && actual.provider !== input.provider)) setOnUpdate.credentialsEnc = credentialsEnc;
  await db
    .insert(agentShipping)
    .values({ orgId, provider: input.provider, credentialsEnc, configJson, updatedAt: now })
    .onConflictDoUpdate({ target: agentShipping.orgId, set: setOnUpdate });
}

export async function getShippingConfig(db: DB, orgId: string): Promise<ShippingConfig | null> {
  const row = (await db.select().from(agentShipping).where(eq(agentShipping.orgId, orgId)))[0];
  if (!row) return null;
  let credentials: Record<string, string> = {};
  if (row.credentialsEnc) {
    try {
      credentials = JSON.parse(decrypt(row.credentialsEnc));
    } catch {
      credentials = {};
    }
  }
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(row.configJson);
  } catch {
    config = {};
  }
  return { provider: row.provider, credentials, config };
}
