import { eq } from "drizzle-orm";
import { decrypt, encrypt } from "@/lib/crypto/encrypt";
import type { DB } from "@/lib/db/client";
import { aiGateway } from "@/lib/db/schema";
import { assertPublicUrl } from "@/lib/security/assert-public-url";
import { errorRespaldo } from "./model-provider";

export type GatewayProvider = "openai" | "anthropic" | "google" | "openrouter" | "custom";
const PROVEEDORES: GatewayProvider[] = ["openai", "anthropic", "google", "openrouter", "custom"];

export type GatewayConfig = {
  chatProvider: GatewayProvider;
  chatModel: string;
  fallbackModel: string | null;
  /** null = mismo proveedor que el principal. */
  fallbackProvider: GatewayProvider | null;
  openaiKey: string | null;
  anthropicKey: string | null;
  googleKey: string | null;
  openrouterKey: string | null;
  customKey: string | null;
  customBaseUrl: string | null;
};

export type GatewayPatch = {
  chatProvider?: GatewayProvider;
  chatModel?: string;
  fallbackModel?: string;
  /** "" = mismo proveedor que el principal. */
  fallbackProvider?: GatewayProvider | "";
  openaiKey?: string;
  anthropicKey?: string;
  googleKey?: string;
  openrouterKey?: string;
  customKey?: string;
  customBaseUrl?: string;
};

export async function getGatewayConfig(db: DB, orgId: string): Promise<GatewayConfig | null> {
  const row = (await db.select().from(aiGateway).where(eq(aiGateway.orgId, orgId)))[0];
  if (!row) return null;
  const dec = (v: string | null): string | null => {
    if (!v) return null;
    try {
      return decrypt(v);
    } catch {
      return null;
    }
  };
  return {
    chatProvider: row.chatProvider,
    chatModel: row.chatModel,
    fallbackModel: row.fallbackModel,
    fallbackProvider: row.fallbackProvider ?? null,
    openaiKey: dec(row.openaiKeyEnc),
    anthropicKey: dec(row.anthropicKeyEnc),
    googleKey: dec(row.googleKeyEnc),
    openrouterKey: dec(row.openrouterKeyEnc),
    customKey: dec(row.customKeyEnc),
    customBaseUrl: row.customBaseUrl,
  };
}

export async function saveGatewayConfig(db: DB, orgId: string, patch: GatewayPatch): Promise<void> {
  const now = new Date();
  const existing = (await db.select().from(aiGateway).where(eq(aiGateway.orgId, orgId)))[0];
  const encOrKeep = (incoming: string | undefined, current: string | null | undefined): string | null => {
    if (incoming && incoming.trim()) return encrypt(incoming.trim());
    return current ?? null;
  };
  const chatProvider = patch.chatProvider ?? existing?.chatProvider ?? "openai";
  const chatModel = patch.chatModel ?? existing?.chatModel ?? "gpt-5-mini";
  const fallbackModel =
    patch.fallbackModel !== undefined
      ? patch.fallbackModel.trim() || null
      : (existing?.fallbackModel ?? null);
  if (patch.fallbackProvider && !PROVEEDORES.includes(patch.fallbackProvider)) {
    throw new Error("Proveedor de respaldo no válido.");
  }
  const fallbackProvider =
    patch.fallbackProvider !== undefined
      ? patch.fallbackProvider || null
      : (existing?.fallbackProvider ?? null);
  // Solo se valida lo que se está cambiando: guardar únicamente una llave no debe
  // fallar por un modelo que ya estaba guardado.
  const cambiaModelo =
    patch.chatProvider !== undefined ||
    patch.chatModel !== undefined ||
    patch.fallbackModel !== undefined ||
    patch.fallbackProvider !== undefined;
  const cruzado = cambiaModelo ? errorRespaldo(chatProvider, chatModel, fallbackProvider, fallbackModel) : null;
  if (cruzado) throw new Error(cruzado);
  const openaiKeyEnc = encOrKeep(patch.openaiKey, existing?.openaiKeyEnc);
  const anthropicKeyEnc = encOrKeep(patch.anthropicKey, existing?.anthropicKeyEnc);
  const googleKeyEnc = encOrKeep(patch.googleKey, existing?.googleKeyEnc);
  const openrouterKeyEnc = encOrKeep(patch.openrouterKey, existing?.openrouterKeyEnc);
  const customKeyEnc = encOrKeep(patch.customKey, existing?.customKeyEnc);
  const customBaseUrl =
    patch.customBaseUrl !== undefined
      ? patch.customBaseUrl.trim() || null
      : (existing?.customBaseUrl ?? null);
  // SSRF: la base custom se valida al guardar (https, host público) y otra vez antes de cada uso.
  if (patch.customBaseUrl !== undefined && customBaseUrl) await assertPublicUrl(customBaseUrl);
  const updatedAt = now;
  await db
    .insert(aiGateway)
    .values({ orgId, chatProvider, chatModel, fallbackModel, fallbackProvider, openaiKeyEnc, anthropicKeyEnc, googleKeyEnc, openrouterKeyEnc, customKeyEnc, customBaseUrl, updatedAt })
    .onConflictDoUpdate({
      target: aiGateway.orgId,
      set: { chatProvider, chatModel, fallbackModel, fallbackProvider, openaiKeyEnc, anthropicKeyEnc, googleKeyEnc, openrouterKeyEnc, customKeyEnc, customBaseUrl, updatedAt },
    });
}
