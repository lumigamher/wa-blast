import { and, desc, eq, gte, or, sql } from "drizzle-orm";
import { getOrCreateConversationByIdentity, type Identity } from "@/lib/inbox/identity";
import type { DB } from "@/lib/db/client";
import { calls, campaignRecipients, campaigns, contacts, messageEvents } from "@/lib/db/schema";
import { matchOptOut } from "@/lib/optout/match";
import { recordOptout } from "@/lib/optout/registry";
import { parseInboundMessage, type ParsedInbound } from "@/lib/inbox/parse-inbound";
import { leerPedido, resumenPedido } from "@/lib/inbox/order";
import { nombresDelCatalogo } from "@/lib/meta/catalog";
import { recordInboundMessage, updateMessageStatusByWamid, getOrCreateConversation } from "@/lib/inbox/store";
import { upsertReaction } from "@/lib/inbox/reactions";
import { ensureInboundMedia } from "@/lib/media/inbound";
import { getOrgSettings } from "@/lib/org/settings";
import { markCallPermission, recordCallEvent, setCallAnswer } from "@/lib/calls/store";
import { shouldAdvanceStatus } from "@/lib/meta/status-rank";
import { maybeDispatchAgentTurn } from "@/lib/agent/dispatch";

/** Ventana en la que un status huérfano todavía puede ser una carrera con el guardado del envío. */
const STATUS_RETRY_WINDOW_MS = 10 * 60 * 1000;

export class StatusNotFoundYet extends Error {
  constructor(wamid: string) {
    super(`status de ${wamid} sin mensaje todavía`);
    this.name = "StatusNotFoundYet";
  }
}

async function releaseStatusGate(db: DB, wamid: string, event: string) {
  await db.delete(messageEvents).where(and(eq(messageEvents.wamid, wamid), eq(messageEvents.event, event)));
}

export async function handleStatusEvent(
  db: DB,
  orgId: string,
  status: { id: string; status: "sent" | "delivered" | "read" | "failed"; timestamp: string; recipient_id?: string; recipient_user_id?: string; errors?: Array<{ message?: string; title?: string }> },
) {
  const ts = new Date(Number(status.timestamp) * 1000);
  // Gate atómico al inicio (índice único wamid+event): solo un procesamiento pasa.
  const inserted = await db
    .insert(messageEvents)
    .values({
      wamid: status.id,
      event: status.status,
      timestamp: ts,
      payload: JSON.stringify(status),
    })
    .onConflictDoNothing({ target: [messageEvents.wamid, messageEvents.event] })
    .returning({ id: messageEvents.id });
  if (inserted.length === 0) return; // webhook retransmitido: ya procesado

  try {
    // Update inbox message status
    // `false` = no existe el mensaje (el status llegó antes de que se guardara la fila).
    // `undefined` (versión anterior de la función) se trata como procesado.
    const updated = (await updateMessageStatusByWamid(db, orgId, status.id, status.status, status.errors?.[0]?.message)) as
      | boolean
      | undefined;

    const [rec] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.wamid, status.id));
    if (!rec) {
      if (updated === false) {
        // Sin mensaje en el inbox ni destinatario de campaña: se libera el gate para que
        // el reintento de Meta lo procese. Si es reciente (carrera con el guardado del
        // envío) se responde error para provocar ese reintento; si es viejo, no vale la pena.
        await releaseStatusGate(db, status.id, status.status);
        if (Date.now() - ts.getTime() < STATUS_RETRY_WINDOW_MS) throw new StatusNotFoundYet(status.id);
      }
      return;
    }

    // Verify the campaign belongs to this org
    const [camp] = await db.select().from(campaigns).where(eq(campaigns.id, rec.campaignId));
    if (!camp || camp.orgId !== orgId) return;

    const counter =
      status.status === "delivered"
        ? { delivered: sql`${campaigns.delivered} + 1` }
        : status.status === "read"
          ? { read: sql`${campaigns.read} + 1` }
          : status.status === "failed"
            ? { failed: sql`${campaigns.failed} + 1` }
            : null;
    if (counter && shouldAdvanceStatus(rec.status, status.status)) {
      // Contador + estado del destinatario en una transacción sincrónica (better-sqlite3).
      db.transaction((tx) => {
        tx.update(campaigns).set(counter).where(eq(campaigns.id, rec.campaignId)).run();
        tx.update(campaignRecipients).set({ status: status.status as "delivered" | "read" | "failed" }).where(eq(campaignRecipients.id, rec.id)).run();
      });
    }
  } catch (e) {
    // Si el procesamiento falla, se libera el gate para que la reentrega de Meta (500) reintente.
    try {
      await db.delete(messageEvents).where(and(eq(messageEvents.wamid, status.id), eq(messageEvents.event, status.status)));
    } catch (d) {
      console.error("[webhook] no se pudo liberar el claim", d);
    }
    throw e;
  }
}

export async function handleInboundMessage(
  db: DB,
  orgId: string,
  msg: { from?: string; id: string; timestamp: string; type: string; text?: { body: string }; reaction?: { message_id: string; emoji: string } } & Record<string, unknown>,
  optoutKeywords: string[],
  profileName: string | null | undefined,
  identity: Identity,
) {
  const ts = new Date(Number(msg.timestamp) * 1000);

  // Handle reactions early and return
  if (msg.type === "reaction" && msg.reaction) {
    const conv = await getOrCreateConversationByIdentity(db, orgId, identity, ts, profileName);
    await upsertReaction(db, {
      orgId, conversationId: conv.id, targetWamid: msg.reaction.message_id,
      direction: "in", emoji: msg.reaction.emoji ?? "",
    });
    return;
  }

  const body = msg.text?.body ?? "";

  // Gate atómico al inicio (índice único wamid+event): solo un procesamiento pasa.
  const inserted = await db
    .insert(messageEvents)
    .values({
      wamid: msg.id,
      event: "replied",
      timestamp: ts,
      payload: JSON.stringify({ from: msg.from ?? identity.bsuid, preview: body.slice(0, 40) }),
    })
    .onConflictDoNothing({ target: [messageEvents.wamid, messageEvents.event] })
    .returning({ id: messageEvents.id });
  if (inserted.length === 0) return; // webhook retransmitido: ya procesado

  try {
    if (body && matchOptOut(body, optoutKeywords)) {
      // Coincide por teléfono O BSUID: un contacto importado solo con teléfono puede escribir
      // su primer mensaje ya con BSUID (y viceversa).
      const match = or(
        identity.phone ? eq(contacts.phone, identity.phone) : undefined,
        identity.bsuid ? eq(contacts.bsuid, identity.bsuid) : undefined,
      );
      if (match) await db.update(contacts).set({ optOutAt: ts }).where(and(eq(contacts.orgId, orgId), match));
      // El registro sobrevive aunque el contacto se borre o no exista todavía.
      await recordOptout(db, orgId, { phone: identity.phone, bsuid: identity.bsuid }, ts);
    }

    const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    // Por teléfono O BSUID: la fila de campaña pudo crearse solo con uno de los dos.
    const recipientMatch = or(
      identity.phone ? eq(campaignRecipients.phone, identity.phone) : undefined,
      identity.bsuid ? eq(campaignRecipients.bsuid, identity.bsuid) : undefined,
    );
    const [recent] = recipientMatch
      ? await db
          .select({ campaignId: campaignRecipients.campaignId })
          .from(campaignRecipients)
          .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
          .where(and(recipientMatch, eq(campaigns.orgId, orgId), gte(campaignRecipients.sentAt, cutoff)))
          .orderBy(desc(campaignRecipients.sentAt))
          .limit(1)
      : [];

    // Parse message once and reuse
    const parsed = await conNombresDelCatalogo(db, orgId, msg, parseInboundMessage(msg));

    // Persist inbound message to inbox. Su dedupe por wamid evita duplicar la fila si un
    // intento anterior alcanzó a insertarla; `duplicate` NO exime de replied ni del agente
    // (el gate ya garantiza que solo un procesamiento llega aquí).
    const { conversationId } = await recordInboundMessage(db, {
      orgId,
      identity,
      wamid: msg.id,
      parsed,
      ts,
      profileName,
    });

    if (recent) {
      await db
        .update(campaigns)
        .set({ replied: sql`${campaigns.replied} + 1` })
        .where(eq(campaigns.id, recent.campaignId));
    }

    // Dispara el agente IA (si la org lo tiene activo y la conversación no está pausada).
    try {
      await maybeDispatchAgentTurn(db, orgId, conversationId, identity);
    } catch (e) {
      console.error("[agent] dispatch fallo", e);
    }

    // Cachea el media entrante sin bloquear el webhook (la ruta /api/inbox/media también
    // lo descarga perezosamente si esto falla). Best-effort: nunca rompe ni retrasa la respuesta.
    if (parsed.mediaId) {
      const mediaId = parsed.mediaId;
      void (async () => {
        const settings = await getOrgSettings(db, orgId);
        if (!settings.metaAccessToken) return;
        await ensureInboundMedia(db, {
          orgId,
          metaMediaId: mediaId,
          accessToken: settings.metaAccessToken,
          directUrl: parsed.mediaUrl,
          mime: parsed.mediaMime,
        });
      })().catch(() => {});
    }
  } catch (e) {
    // Si el procesamiento falla, se libera el gate para que la reentrega de Meta (500) reintente.
    try {
      await db.delete(messageEvents).where(and(eq(messageEvents.wamid, msg.id), eq(messageEvents.event, "replied")));
    } catch (d) {
      console.error("[webhook] no se pudo liberar el claim", d);
    }
    throw e;
  }
}

/**
 * Un carrito del catálogo solo trae el código de cada producto: se le ponen los
 * nombres del catálogo de Meta. Si no se puede (sin token, sin permiso, Meta
 * lento), queda con los códigos; nunca rompe el webhook.
 */
async function conNombresDelCatalogo(db: DB, orgId: string, msg: Record<string, unknown>, parsed: ParsedInbound): Promise<ParsedInbound> {
  const pedido = parsed.type === "order" ? leerPedido(msg) : null;
  if (!pedido) return parsed;
  try {
    const { metaAccessToken } = await getOrgSettings(db, orgId);
    if (!metaAccessToken) return parsed;
    const nombres = await nombresDelCatalogo(metaAccessToken, pedido.catalogId, pedido.items.map((i) => i.retailerId));
    return nombres.size ? { ...parsed, body: resumenPedido(pedido, nombres) } : parsed;
  } catch {
    return parsed;
  }
}

export async function handleCallEvent(
  db: DB,
  orgId: string,
  call: { id: string; from?: string; to?: string; event: string; timestamp?: string; direction?: string; status?: string; duration?: number; session?: { sdp?: string; sdp_type?: string } },
) {
  const phoneRaw = call.direction === "BUSINESS_INITIATED" ? call.to : call.from;
  if (!phoneRaw) return;
  const phone = "+" + phoneRaw.replace(/^\+/, "");
  const ts = call.timestamp ? new Date(Number(call.timestamp) * 1000) : new Date();
  const direction: "in" | "out" = call.direction === "BUSINESS_INITIATED" ? "out" : "in";
  const conv = await getOrCreateConversation(db, orgId, phone, ts);
  // Saliente: el SDP answer del usuario llega aquí → persistirlo en la fila existente.
  if (direction === "out" && call.session?.sdp && call.session?.sdp_type === "answer") {
    const [existing] = await db.select().from(calls).where(and(eq(calls.orgId, orgId), eq(calls.wacid, call.id)));
    if (existing) await setCallAnswer(db, orgId, existing.id, call.session.sdp);
  }
  const event: "connect" | "terminate" = call.event === "terminate" ? "terminate" : "connect";
  await recordCallEvent(db, {
    orgId,
    conversationId: conv.id,
    phone,
    wacid: call.id,
    direction,
    event,
    status: call.status,
    durationSec: call.duration,
    sdp: call.session?.sdp,
    sdpType: call.session?.sdp_type,
    ts,
  });
}

export async function handleCallPermissionReply(
  db: DB,
  orgId: string,
  reply: { fromPhone: string; response: string; expirationTs?: number },
) {
  const phone = "+" + reply.fromPhone.replace(/^\+/, "");
  const conv = await getOrCreateConversation(db, orgId, phone, new Date());
  if (!conv.contactId) return;
  const accepted = reply.response.toLowerCase().includes("accept");
  if (!accepted) {
    // rechazo: dejar permiso temporal ya expirado (no vigente)
    await markCallPermission(db, orgId, conv.contactId, "temporary", new Date(0));
    return;
  }
  if (reply.expirationTs) {
    await markCallPermission(db, orgId, conv.contactId, "temporary", new Date(reply.expirationTs * 1000));
  } else {
    await markCallPermission(db, orgId, conv.contactId, "permanent", null);
  }
}
