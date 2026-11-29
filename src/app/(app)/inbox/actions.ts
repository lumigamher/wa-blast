"use server";

import { requireModuleAccess } from "@/lib/billing/require-module";
import { revalidatePath } from "next/cache";
import { readFile } from "node:fs/promises";
import { requireOrg } from "@/lib/auth/session";
import { checkSubscriptionGate } from "@/lib/billing/gate";
import { db } from "@/lib/db/client";
import { getThread, markConversationRead, recordOutboundMessage, setConversationStatus, listConversations, listConversationsPage, } from "@/lib/inbox/store";
import type { CursorBandeja } from "@/lib/inbox/paginacion";
import { upsertReaction } from "@/lib/inbox/reactions";
import { isWindowOpen } from "@/lib/inbox/window";
import { sendMedia, sendReaction, sendTemplate, sendText, uploadMedia } from "@/lib/meta/client";
import { recipientFrom } from "@/lib/meta/recipient";
import { getOrgSettings } from "@/lib/org/settings";
import { getMediaAsset, saveMediaAsset } from "@/lib/media/store";
import { isWhatsAppImageMime, toJpeg, toOggOpus, toWebpSticker } from "@/lib/media/transcode";
import { explainMetaError } from "@/lib/meta/error-explain";
import { decodificarBase64, validarAdjunto } from "@/lib/inbox/media-limits";
import { addNote, deleteNote } from "@/lib/inbox/notes";
import { addSticker, listStickers } from "@/lib/inbox/stickers";
import { listTemplates, credsFromSettings } from "@/lib/meta/graph";
import { pauseAgent, setAgentPaused } from "@/lib/agent/pause";
import { getAgentConfig } from "@/lib/agent/config";
import { leidoAlAbrirChat, leidoTrasRespuestaDelEquipo } from "@/lib/inbox/leido";
import { createLabel, deleteLabel, setConversationLabels, listLabels, labelsByConversation } from "@/lib/inbox/labels";
import type { ButtonSpec } from "@/lib/meta/types";

export type SendResult = { ok: true } | { ok: false; error: string; windowClosed?: boolean };

export async function sendMessageAction(
  conversationId: string,
  body: string,
  opts?: { replyTo?: string },
): Promise<SendResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };
  if (!body.trim()) return { ok: false, error: "Escribe un mensaje" };

  const thread = await getThread(db, orgId, conversationId);
  if (!thread) return { ok: false, error: "Conversación no encontrada" };

  if (!isWindowOpen(thread.conversation.lastIncomingAt)) {
    return { ok: false, error: "La ventana de 24h está cerrada. Usa una plantilla.", windowClosed: true };
  }

  const settings = await getOrgSettings(db, orgId);
  const r = await sendText(settings, { to: recipientFrom(thread.conversation), body, replyTo: opts?.replyTo });

  if ("error" in r) {
    await recordOutboundMessage(db, {
      orgId,
      conversationId,
      wamid: null,
      type: "text",
      body,
      status: "failed",
      errorMessage: r.error.message,
    });
    return { ok: false, error: `No se pudo enviar: ${r.error.message}` };
  }

  await recordOutboundMessage(db, {
    orgId,
    conversationId,
    wamid: r.wamid,
    type: "text",
    body,
    status: "sent",
    replyToWamid: opts?.replyTo,
  });

  // Pause AI agent on human handoff
  await pauseAgent(db, conversationId);
  // El equipo respondió: ahora sí el cliente ve sus mensajes como leídos.
  await leidoTrasRespuestaDelEquipo(db, orgId, conversationId);

  revalidatePath(`/inbox/${conversationId}`);
  return { ok: true };
}

export async function sendTemplateToConversationAction(
  conversationId: string,
  input: { templateName: string; language: string; params: string[] },
): Promise<SendResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const thread = await getThread(db, orgId, conversationId);
  if (!thread) return { ok: false, error: "Conversación no encontrada" };

  const settings = await getOrgSettings(db, orgId);
  const components = input.params.length
    ? [{ type: "body", parameters: input.params.map((t) => ({ type: "text", text: t })) }]
    : [];

  const r = await sendTemplate(settings, {
    to: recipientFrom(thread.conversation),
    templateName: input.templateName,
    language: input.language,
    components,
  });

  // Build payload JSON for template rendering with buttons
  let payloadJson: string | null = null;
  try {
    const creds = credsFromSettings(settings);
    if (creds) {
      const templates = await listTemplates(creds);
      const template = templates.find((t) => t.name === input.templateName);
      if (template) {
        const bodyComp = template.components.find((c) => c.type === "BODY");
        const buttonsComp = template.components.find((c) => c.type === "BUTTONS");
        const headerComp = template.components.find((c) => c.type === "HEADER");

        const buttonSpecs: ButtonSpec[] = [];
        if (buttonsComp?.buttons) {
          for (const btn of buttonsComp.buttons) {
            if (btn.type === "QUICK_REPLY") {
              buttonSpecs.push({ type: "QUICK_REPLY", text: btn.text });
            } else if (btn.type === "URL") {
              buttonSpecs.push({ type: "URL", text: btn.text, url: btn.url || "" });
            } else if (btn.type === "PHONE_NUMBER") {
              buttonSpecs.push({ type: "PHONE_NUMBER", text: btn.text, phone_number: btn.phone_number || "" });
            }
          }
        }

        // Substitute params into body text
        let renderedBody = bodyComp?.text || "";
        for (let i = 0; i < input.params.length; i++) {
          renderedBody = renderedBody.replace(`{{${i + 1}}}`, input.params[i]);
        }

        payloadJson = JSON.stringify({
          kind: "template",
          templateName: input.templateName,
          language: input.language,
          headerType: headerComp?.format,
          bodyText: renderedBody,
          buttons: buttonSpecs,
        });
      }
    }
  } catch {
    // Silently continue; we'll use fallback body
  }

  const messageBody = payloadJson
    ? JSON.parse(payloadJson).bodyText || `[plantilla ${input.templateName}]`
    : `[plantilla ${input.templateName}]`;

  if ("error" in r) {
    await recordOutboundMessage(db, {
      orgId,
      conversationId,
      wamid: null,
      type: "template",
      body: messageBody,
      status: "failed",
      errorMessage: r.error.message,
      payloadJson,
    });
    return { ok: false, error: `No se pudo enviar: ${r.error.message}` };
  }

  await recordOutboundMessage(db, {
    orgId,
    conversationId,
    wamid: r.wamid,
    type: "template",
    body: messageBody,
    status: "sent",
    payloadJson,
  });

  // Pause AI agent on human handoff
  await pauseAgent(db, conversationId);
  // El equipo respondió: ahora sí el cliente ve sus mensajes como leídos.
  await leidoTrasRespuestaDelEquipo(db, orgId, conversationId);

  revalidatePath(`/inbox/${conversationId}`);
  return { ok: true };
}

export async function markReadAction(conversationId: string): Promise<void> {
  const { orgId } = await requireOrg();
  // Leído interno (contador de la bandeja del equipo): siempre.
  await markConversationRead(db, orgId, conversationId);
  // Recibo que ve el cliente en WhatsApp: solo si la conversación la lleva el
  // agente y la org tiene prendido «Marcar como leído» (Configuración › Meta).
  await leidoAlAbrirChat(db, orgId, conversationId);
}

export async function sendMediaAction(
  conversationId: string,
  input: { kind: "image" | "audio" | "video" | "document"; dataBase64: string; mime: string; filename?: string; caption?: string; replyTo?: string },
): Promise<SendResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const thread = await getThread(db, orgId, conversationId);
  if (!thread) return { ok: false, error: "Conversación no encontrada" };

  if (!isWindowOpen(thread.conversation.lastIncomingAt)) {
    return { ok: false, error: "La ventana de 24h está cerrada. Usa una plantilla.", windowClosed: true };
  }

  if (!["image", "audio", "video", "document"].includes(input.kind)) {
    return { ok: false, error: "Tipo de archivo no válido." };
  }
  const decoded = decodificarBase64(input.dataBase64 ?? "");
  if (!decoded) return { ok: false, error: "No se pudo leer el archivo. Intenta adjuntarlo de nuevo." };
  const invalido = validarAdjunto({ kind: input.kind, mime: input.mime ?? "", bytes: decoded });
  if (invalido) return { ok: false, error: invalido };

  const settings = await getOrgSettings(db, orgId);

  let mime = input.mime.toLowerCase();
  let bytesToSend: Uint8Array = decoded;
  // WhatsApp solo entrega jpeg/png: webp, heic y gif se convierten a jpeg.
  if (input.kind === "image" && !isWhatsAppImageMime(mime)) {
    try {
      bytesToSend = await toJpeg(decoded.buffer.slice(decoded.byteOffset, decoded.byteOffset + decoded.byteLength) as ArrayBuffer);
      mime = "image/jpeg";
    } catch {
      return { ok: false, error: "No se pudo preparar la imagen. Prueba con una JPG o PNG." };
    }
  }
  const arrayBuffer = bytesToSend.buffer.slice(
    bytesToSend.byteOffset,
    bytesToSend.byteOffset + bytesToSend.byteLength,
  ) as ArrayBuffer;
  const filename =
    input.kind === "image" && mime === "image/jpeg" && input.filename
      ? input.filename.replace(/\.[^.]+$/, "") + ".jpg"
      : input.filename;

  // Upload media
  const uploadRes = await uploadMedia(settings, { bytes: arrayBuffer, mime, filename });
  if ("error" in uploadRes) {
    await recordOutboundMessage(db, {
      orgId,
      conversationId,
      wamid: null,
      type: input.kind,
      body: input.caption ?? null,
      status: "failed",
      errorMessage: uploadRes.error.message,
    });
    return { ok: false, error: `No se pudo subir el archivo: ${explainMetaError(uploadRes.error.message)}` };
  }

  // Send media
  const sendRes = await sendMedia(settings, {
    to: recipientFrom(thread.conversation),
    kind: input.kind,
    mediaId: uploadRes.mediaId,
    caption: input.caption,
    filename,
    replyTo: input.replyTo,
  });

  if ("error" in sendRes) {
    await recordOutboundMessage(db, {
      orgId,
      conversationId,
      wamid: null,
      type: input.kind,
      body: input.caption ?? null,
      status: "failed",
      errorMessage: sendRes.error.message,
    });
    return { ok: false, error: `No se pudo enviar: ${explainMetaError(sendRes.error.message)}` };
  }

  const asset = await saveMediaAsset(db, { orgId, bytes: arrayBuffer, mime, kind: input.kind });
  await recordOutboundMessage(db, {
    orgId, conversationId, wamid: sendRes.wamid, type: input.kind,
    body: input.caption ?? null, status: "sent", mediaId: asset.id, replyToWamid: input.replyTo,
  });

  // Pause AI agent on human handoff
  await pauseAgent(db, conversationId);
  // El equipo respondió: ahora sí el cliente ve sus mensajes como leídos.
  await leidoTrasRespuestaDelEquipo(db, orgId, conversationId);

  revalidatePath(`/inbox/${conversationId}`);
  return { ok: true };
}

export async function sendReactionAction(
  conversationId: string,
  input: { wamid: string; emoji: string },
): Promise<SendResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const thread = await getThread(db, orgId, conversationId);
  if (!thread) return { ok: false, error: "Conversación no encontrada" };

  if (!isWindowOpen(thread.conversation.lastIncomingAt)) {
    return { ok: false, error: "La ventana de 24h está cerrada.", windowClosed: true };
  }

  const settings = await getOrgSettings(db, orgId);
  const sendRes = await sendReaction(settings, { to: recipientFrom(thread.conversation), wamid: input.wamid, emoji: input.emoji });
  if ("error" in sendRes) return { ok: false, error: `No se pudo enviar la reacción: ${sendRes.error.message}` };

  await upsertReaction(db, { orgId, conversationId, targetWamid: input.wamid, direction: "out", emoji: input.emoji });
  revalidatePath(`/inbox/${conversationId}`);
  return { ok: true };
}

export async function sendVoiceAction(
  conversationId: string,
  input: { dataBase64: string; mime: string; replyTo?: string },
): Promise<SendResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const thread = await getThread(db, orgId, conversationId);
  if (!thread) return { ok: false, error: "Conversación no encontrada" };

  if (!isWindowOpen(thread.conversation.lastIncomingAt)) {
    return { ok: false, error: "La ventana de 24h está cerrada. Usa una plantilla.", windowClosed: true };
  }

  const raw = Buffer.from(input.dataBase64, "base64");
  let ogg: Uint8Array;
  try {
    ogg = await toOggOpus(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  } catch (e) {
    return { ok: false, error: `No se pudo procesar el audio: ${e instanceof Error ? e.message : "error"}` };
  }

  const oggBuf = Buffer.from(ogg);
  const settings = await getOrgSettings(db, orgId);
  const up = await uploadMedia(settings, {
    bytes: oggBuf.buffer.slice(oggBuf.byteOffset, oggBuf.byteOffset + oggBuf.byteLength),
    mime: "audio/ogg",
    filename: "voz.ogg",
  });
  if ("error" in up) {
    console.error(`[voice] upload error: ${up.error.message}`);
    return { ok: false, error: `No se pudo subir la voz: ${up.error.message}` };
  }
  const sendRes = await sendMedia(settings, { to: recipientFrom(thread.conversation), kind: "audio", mediaId: up.mediaId });
  if ("error" in sendRes) {
    await recordOutboundMessage(db, {
      orgId,
      conversationId,
      wamid: null,
      type: "audio",
      body: null,
      status: "failed",
      errorMessage: sendRes.error.message,
    });
    return { ok: false, error: `No se pudo enviar: ${sendRes.error.message}` };
  }

  const asset = await saveMediaAsset(db, {
    orgId,
    bytes: oggBuf.buffer.slice(oggBuf.byteOffset, oggBuf.byteOffset + oggBuf.byteLength),
    mime: "audio/ogg",
    kind: "audio",
  });
  await recordOutboundMessage(db, {
    orgId,
    conversationId,
    wamid: sendRes.wamid,
    type: "audio",
    body: null,
    status: "sent",
    mediaId: asset.id,
    replyToWamid: input.replyTo,
  });

  // Pause AI agent on human handoff
  await pauseAgent(db, conversationId);
  // El equipo respondió: ahora sí el cliente ve sus mensajes como leídos.
  await leidoTrasRespuestaDelEquipo(db, orgId, conversationId);

  revalidatePath(`/inbox/${conversationId}`);
  return { ok: true };
}

export async function addStickerAction(input: { dataBase64: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const { orgId } = await requireOrg();
  const raw = Buffer.from(input.dataBase64, "base64");
  let webp: Uint8Array;
  try {
    webp = await toWebpSticker(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  } catch (e) {
    return { ok: false, error: `No se pudo crear el sticker: ${e instanceof Error ? e.message : "error"}` };
  }

  await addSticker(db, orgId, { webp });
  revalidatePath(`/inbox`);
  return { ok: true };
}

export async function sendStickerAction(conversationId: string, input: { stickerId: string; replyTo?: string }): Promise<SendResult> {
  const { orgId } = await requireOrg();
  const gate = await checkSubscriptionGate(db, orgId);
  if (!gate.ok) return { ok: false, error: gate.error };

  const thread = await getThread(db, orgId, conversationId);
  if (!thread) return { ok: false, error: "Conversación no encontrada" };

  if (!isWindowOpen(thread.conversation.lastIncomingAt)) {
    return { ok: false, error: "La ventana de 24h está cerrada. Usa una plantilla.", windowClosed: true };
  }

  const list = await listStickers(db, orgId);
  const sticker = list.find((s) => s.id === input.stickerId);
  if (!sticker) return { ok: false, error: "Sticker no encontrado" };

  const asset = await getMediaAsset(db, sticker.assetId);
  if (!asset) return { ok: false, error: "Sticker no disponible" };

  const bytes = await readFile(asset.path);
  const settings = await getOrgSettings(db, orgId);
  const up = await uploadMedia(settings, {
    bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    mime: "image/webp",
    filename: "sticker.webp",
  });
  if ("error" in up) return { ok: false, error: `No se pudo subir el sticker: ${up.error.message}` };

  const sendRes = await sendMedia(settings, { to: recipientFrom(thread.conversation), kind: "sticker", mediaId: up.mediaId });
  if ("error" in sendRes) {
    await recordOutboundMessage(db, {
      orgId,
      conversationId,
      wamid: null,
      type: "sticker",
      body: null,
      status: "failed",
      errorMessage: sendRes.error.message,
      mediaId: asset.id,
    });
    return { ok: false, error: `No se pudo enviar: ${sendRes.error.message}` };
  }

  await recordOutboundMessage(db, {
    orgId,
    conversationId,
    wamid: sendRes.wamid,
    type: "sticker",
    body: null,
    status: "sent",
    mediaId: asset.id,
    replyToWamid: input.replyTo,
  });

  // Pause AI agent on human handoff
  await pauseAgent(db, conversationId);
  // El equipo respondió: ahora sí el cliente ve sus mensajes como leídos.
  await leidoTrasRespuestaDelEquipo(db, orgId, conversationId);

  revalidatePath(`/inbox/${conversationId}`);
  return { ok: true };
}

export async function addNoteAction(conversationId: string, body: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const { orgId, session } = await requireOrg();
  if (!body.trim()) return { ok: false, error: "La nota no puede estar vacía" };

  const thread = await getThread(db, orgId, conversationId);
  if (!thread) return { ok: false, error: "Conversación no encontrada" };

  const authorName = session.user.name ?? session.user.email;
  await addNote(db, orgId, {
    conversationId,
    authorUserId: session.user.id,
    authorName,
    body,
  });
  revalidatePath(`/inbox/${conversationId}`);
  return { ok: true };
}

export async function deleteNoteAction(conversationId: string, noteId: string): Promise<void> {
  const { orgId } = await requireOrg();
  await deleteNote(db, orgId, noteId);
  revalidatePath(`/inbox/${conversationId}`);
}

export async function resolveConversationAction(conversationId: string, resolved: boolean): Promise<void> {
  const { orgId } = await requireOrg();
  await setConversationStatus(db, orgId, conversationId, resolved ? "resolved" : "open");
  revalidatePath(`/inbox/${conversationId}`);
  revalidatePath(`/inbox`);
}

export async function setAgentPausedAction(
  conversationId: string,
  paused: boolean,
): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await setAgentPaused(db, orgId, conversationId, paused);
    revalidatePath(`/inbox/${conversationId}`);
    revalidatePath(`/inbox`);
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error desconocido" };
  }
}

export async function createLabelAction(input: {
  name: string;
  color: string;
}): Promise<{ ok: true; id: string } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    const id = await createLabel(db, orgId, input);
    revalidatePath(`/inbox`);
    return { ok: true, id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error desconocido" };
  }
}

export async function deleteLabelAction(id: string): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await deleteLabel(db, orgId, id);
    revalidatePath(`/inbox`);
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error desconocido" };
  }
}

export async function setConversationLabelsAction(
  conversationId: string,
  labelIds: string[],
): Promise<{ ok: true } | { error: string }> {
  const { orgId } = await requireOrg();
  try {
    await setConversationLabels(db, orgId, conversationId, labelIds);
    revalidatePath(`/inbox`);
    revalidatePath(`/inbox/${conversationId}`);
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error desconocido" };
  }
}

// ============================================================================
// getInboxData: Server action for fetching list pane data
// ============================================================================

// ============================================================================
// getInboxData: Server action for fetching list pane data
// ============================================================================

export type Conversation = Awaited<ReturnType<typeof listConversations>>[0];
export type Label = Awaited<ReturnType<typeof listLabels>>[0];

export async function getInboxData(params: {
  q?: string;
  unreadOnly?: string;
  status?: string;
  agent?: string;
  label?: string;
  /** Último chat ya cargado: trae la página siguiente. */
  cursor?: CursorBandeja | null;
}): Promise<{
  conversations: (Conversation & { labels: Label[] })[];
  nextCursor: CursorBandeja | null;
  allLabels: Label[];
  agentEnabled: boolean;
}> {
  await requireModuleAccess("inbox");
  const { orgId } = await requireOrg();

  const agentConfig = await getAgentConfig(db, orgId);
  const allLabels = await listLabels(db, orgId);

  const { items: conversations, nextCursor } = await listConversationsPage(db, orgId, {
    cursor: params.cursor ?? null,
    q: params.q ?? undefined,
    unreadOnly: params.unreadOnly === "true",
    status: (params.status as "open" | "resolved" | "all" | undefined) ?? undefined,
    agent: (params.agent as "ia" | "humano" | "all" | undefined) ?? undefined,
    labelId: params.label ?? undefined,
  });

  const labelMap = await labelsByConversation(
    db,
    orgId,
    conversations.map((c) => c.id),
  );

  return {
    conversations: conversations.map((c) => ({
      ...c,
      labels: labelMap[c.id] ?? [],
    })),
    nextCursor,
    allLabels,
    agentEnabled: agentConfig.enabled,
  };
}
