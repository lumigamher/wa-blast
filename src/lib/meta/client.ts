import { addressFields, type Recipient } from "./recipient";
import type { DecryptedSettings } from "@/lib/org/settings";

export const GRAPH_TIMEOUT_MS = 15_000;

export type SendTemplateParams = {
  to: string | Recipient;
  templateName: string;
  language: string;
  components?: unknown[];
};

export type SendTextParams = {
  to: string | Recipient;
  body: string;
  replyTo?: string;
};

export type SendFlowParams = {
  to: string | Recipient;
  flowId: string;
  cta: string;
  bodyText: string;
};

export type MetaError = {
  code: number;
  message: string;
  type:
    | "rate_limit"
    | "invalid_number"
    | "outside_24h"
    | "undeliverable"
    | "template_paused"
    | "auth"
    | "timeout"
    | "unknown";
};

/**
 * fetch a Graph que nunca lanza: un timeout o un fallo de red se devuelven como
 * `{ error }` tipado (así no revienta la server action). El timeout se distingue
 * de un rechazo de Meta con type "timeout".
 */
export async function graphFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number = GRAPH_TIMEOUT_MS,
): Promise<{ res: Response } | { error: MetaError }> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    return { res };
  } catch (e) {
    const name = (e as { name?: string } | null)?.name;
    if (name === "TimeoutError" || name === "AbortError") {
      return { error: { code: 0, message: "Tiempo de espera agotado con Meta", type: "timeout" } };
    }
    return { error: { code: 0, message: "No se pudo conectar con Meta", type: "unknown" } };
  }
}

async function readJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function sendText(
  settings: DecryptedSettings,
  p: SendTextParams,
): Promise<{ wamid: string } | { error: MetaError }> {
  if (!settings.metaPhoneId || !settings.metaAccessToken) {
    return { error: { code: 0, message: "Meta creds not configured", type: "auth" } };
  }
  const url = `https://graph.facebook.com/v22.0/${settings.metaPhoneId}/messages`;
  const payload: Record<string, unknown> = {
    messaging_product: "whatsapp",
    ...addressFields(p.to),
    type: "text",
    text: { body: p.body },
  };
  if (p.replyTo) payload.context = { message_id: p.replyTo };
  const out = await graphFetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${settings.metaAccessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if ("error" in out) return { error: out.error };
  const res = out.res;

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { code: number; message: string } };
    return { error: classify(body.error?.code, body.error?.message) };
  }
  return wamidFrom(await readJson<{ messages?: { id: string }[] }>(res));
}

export async function sendTemplate(
  settings: DecryptedSettings,
  p: SendTemplateParams,
): Promise<{ wamid: string } | { error: MetaError }> {
  if (!settings.metaPhoneId || !settings.metaAccessToken) {
    return { error: { code: 0, message: "Meta creds not configured", type: "auth" } };
  }
  const url = `https://graph.facebook.com/v22.0/${settings.metaPhoneId}/messages`;
  const out = await graphFetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${settings.metaAccessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      ...addressFields(p.to),
      type: "template",
      template: {
        name: p.templateName,
        language: { code: p.language },
        components: p.components ?? [],
      },
    }),
  });
  if ("error" in out) return { error: out.error };
  const res = out.res;

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { code: number; message: string } };
    return { error: classify(body.error?.code, body.error?.message) };
  }
  return wamidFrom(await readJson<{ messages?: { id: string }[] }>(res));
}

export async function sendFlow(
  settings: DecryptedSettings,
  p: SendFlowParams,
): Promise<{ wamid: string } | { error: MetaError }> {
  if (!settings.metaPhoneId || !settings.metaAccessToken) {
    return { error: { code: 0, message: "Meta creds not configured", type: "auth" } };
  }
  const url = `https://graph.facebook.com/v22.0/${settings.metaPhoneId}/messages`;
  const flowToken = `flow_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const out = await graphFetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${settings.metaAccessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      ...addressFields(p.to),
      type: "interactive",
      interactive: {
        type: "flow",
        body: { text: p.bodyText },
        action: {
          name: "flow",
          parameters: {
            flow_message_version: "3",
            flow_id: p.flowId,
            flow_token: flowToken,
            flow_cta: p.cta,
            flow_action: "navigate",
          },
        },
      },
    }),
  });
  if ("error" in out) return { error: out.error };
  const res = out.res;

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { code: number; message: string } };
    return { error: classify(body.error?.code, body.error?.message) };
  }
  return wamidFrom(await readJson<{ messages?: { id: string }[] }>(res));
}

export async function markRead(
  settings: DecryptedSettings,
  p: { wamid: string; typing?: boolean },
): Promise<{ ok: true } | { error: MetaError }> {
  if (!settings.metaPhoneId || !settings.metaAccessToken)
    return { error: { code: 0, message: "Meta creds not configured", type: "auth" } };
  const body: Record<string, unknown> = { messaging_product: "whatsapp", status: "read", message_id: p.wamid };
  if (p.typing) body.typing_indicator = { type: "text" };
  const out = await graphFetch(`https://graph.facebook.com/v22.0/${settings.metaPhoneId}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${settings.metaAccessToken}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if ("error" in out) return { error: out.error };
  const res = out.res;
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: { code: number; message: string } };
    return { error: classify(j.error?.code, j.error?.message) };
  }
  return { ok: true };
}

export async function uploadMedia(
  settings: DecryptedSettings,
  p: { bytes: ArrayBuffer; mime: string; filename?: string },
): Promise<{ mediaId: string } | { error: MetaError }> {
  if (!settings.metaPhoneId || !settings.metaAccessToken)
    return { error: { code: 0, message: "Meta creds not configured", type: "auth" } };
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", p.mime);
  form.append("file", new Blob([p.bytes], { type: p.mime }), p.filename ?? "upload");
  const out = await graphFetch(`https://graph.facebook.com/v22.0/${settings.metaPhoneId}/media`, {
    method: "POST",
    headers: { authorization: `Bearer ${settings.metaAccessToken}` },
    body: form,
  });
  if ("error" in out) return { error: out.error };
  const res = out.res;
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: { code: number; message: string } };
    return { error: classify(j.error?.code, j.error?.message) };
  }
  const j = await readJson<{ id?: string }>(res);
  if (!j?.id) return { error: { code: 0, message: "Respuesta inválida de Meta", type: "unknown" } };
  return { mediaId: j.id };
}

export async function sendMedia(
  settings: DecryptedSettings,
  p: { to: string | Recipient; kind: "image" | "audio" | "video" | "document" | "sticker"; mediaId: string; caption?: string; filename?: string; replyTo?: string },
): Promise<{ wamid: string } | { error: MetaError }> {
  if (!settings.metaPhoneId || !settings.metaAccessToken)
    return { error: { code: 0, message: "Meta creds not configured", type: "auth" } };
  const media: Record<string, unknown> = { id: p.mediaId };
  if (p.caption && (p.kind === "image" || p.kind === "video" || p.kind === "document")) media.caption = p.caption;
  if (p.filename && p.kind === "document") media.filename = p.filename;
  const body: Record<string, unknown> = { messaging_product: "whatsapp", ...addressFields(p.to), type: p.kind, [p.kind]: media };
  if (p.replyTo) body.context = { message_id: p.replyTo };
  const out = await graphFetch(`https://graph.facebook.com/v22.0/${settings.metaPhoneId}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${settings.metaAccessToken}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if ("error" in out) return { error: out.error };
  const res = out.res;
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: { code: number; message: string } };
    return { error: classify(j.error?.code, j.error?.message) };
  }
  return wamidFrom(await readJson<{ messages?: { id: string }[] }>(res));
}

export async function sendReaction(
  settings: DecryptedSettings,
  p: { to: string | Recipient; wamid: string; emoji: string },
): Promise<{ wamid: string } | { error: MetaError }> {
  if (!settings.metaPhoneId || !settings.metaAccessToken)
    return { error: { code: 0, message: "Meta creds not configured", type: "auth" } };
  const out = await graphFetch(`https://graph.facebook.com/v22.0/${settings.metaPhoneId}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${settings.metaAccessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...addressFields(p.to), type: "reaction", reaction: { message_id: p.wamid, emoji: p.emoji } }),
  });
  if ("error" in out) return { error: out.error };
  const res = out.res;
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: { code: number; message: string } };
    return { error: classify(j.error?.code, j.error?.message) };
  }
  return wamidFrom(await readJson<{ messages?: { id: string }[] }>(res));
}

function wamidFrom(body: { messages?: { id: string }[] } | null): { wamid: string } | { error: MetaError } {
  const id = body?.messages?.[0]?.id;
  if (!id) return { error: { code: 0, message: "Respuesta inválida de Meta", type: "unknown" } };
  return { wamid: id };
}

export function classify(code?: number, message?: string): MetaError {
  const msg = message ?? "unknown";
  if (code === 130429) return { code, message: msg, type: "rate_limit" };
  if (code === 131047) return { code, message: msg, type: "outside_24h" };
  if (code === 131026) return { code, message: msg, type: "undeliverable" };
  if (code === 132000 || code === 132001 || code === 132007)
    return { code: code, message: msg, type: "template_paused" };
  if (code === 190 || code === 10) return { code: code, message: msg, type: "auth" };
  if (code === 131008) return { code: code, message: msg, type: "invalid_number" };
  return { code: code ?? 0, message: msg, type: "unknown" };
}
