import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, like, lt, or, type SQL, sql } from "drizzle-orm";
import { getCallsForConversation } from "@/lib/calls/store";
import type { DB } from "@/lib/db/client";
import {
  contacts,
  conversations,
  conversationLabelLinks,
  messages,
} from "@/lib/db/schema";
import { recordFlowResponseSync } from "@/lib/flows/responses";
import { getOrCreateConversationByIdentity, type Identity } from "@/lib/inbox/identity";
import { shouldAdvanceStatus } from "@/lib/meta/status-rank";
import { listNotes } from "@/lib/inbox/notes";
import type { ParsedInbound } from "@/lib/inbox/parse-inbound";
import { getReactionsForMessages } from "@/lib/inbox/reactions";
import { CHATS_POR_PAGINA, type CursorBandeja } from "@/lib/inbox/paginacion";

/** Choque con un índice único (p. ej. messages_org_wamid en una carrera). */
function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  return code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY";
}

/**
 * Atajo para los llamadores que sí tienen teléfono (llamadas, worker de
 * campañas). Delega en la resolución por identidad para no duplicar las reglas.
 */
export async function getOrCreateConversation(
  db: DB,
  orgId: string,
  phone: string,
  ts: Date,
  profileName?: string | null,
) {
  return getOrCreateConversationByIdentity(db, orgId, { phone }, ts, profileName);
}

export async function recordInboundMessage(
  db: DB,
  input: {
    orgId: string;
    identity: Identity;
    wamid: string;
    parsed: ParsedInbound;
    ts: Date;
    profileName?: string | null;
  },
): Promise<{ conversationId: string; duplicate: boolean }> {
  const conv = await getOrCreateConversationByIdentity(
    db,
    input.orgId,
    input.identity,
    input.ts,
    input.profileName,
  );

  // dedupe por wamid: verificar manualmente si ya existe
  if (input.wamid) {
    const dup = (
      await db
        .select()
        .from(messages)
        .where(
          and(eq(messages.orgId, input.orgId), eq(messages.wamid, input.wamid)),
        )
    )[0];
    if (dup) return { conversationId: conv.id, duplicate: true };
  }

  // Mensaje + contadores de la conversación + respuesta de formulario en UNA transacción
  // sincrónica (better-sqlite3): o se aplica todo o nada, así que una reentrega nunca ve
  // el mensaje guardado sin sus efectos. recordFlowResponseSync solo toca la DB.
  // Si dos entregas del mismo wamid pasan la verificación a la vez, la segunda choca
  // con el índice único: la transacción se revierte entera y se trata como duplicado.
  // Solo el choque del INSERT del mensaje cuenta como duplicado; uno de otra
  // sentencia (p. ej. la respuesta de formulario) se relanza para no perderlo.
  let messageConflict = false;
  try {
    db.transaction((tx) => {
      try {
        tx.insert(messages)
          .values({
            id: randomUUID(),
            conversationId: conv.id,
            orgId: input.orgId,
            direction: "in",
            wamid: input.wamid,
            type: input.parsed.type,
            body: input.parsed.body,
            mediaId: input.parsed.mediaId,
            status: null,
            errorMessage: null,
            payloadJson: input.parsed.payloadJson,
            replyToWamid: input.parsed.replyToWamid,
            createdAt: input.ts,
          })
          .run();
      } catch (e) {
        if (isUniqueViolation(e)) messageConflict = true;
        throw e;
      }

      tx.update(conversations)
        .set({
          lastMessageAt: input.ts,
          lastIncomingAt: input.ts,
          unreadCount: sql`${conversations.unreadCount} + 1`,
          // Un chat resuelto vuelve a Abiertas cuando el cliente escribe y ahí
          // empieza una atención nueva (el agente no arrastra la anterior); una
          // reacción suelta no cuenta como conversación nueva. En el UPDATE,
          // `status` todavía es el valor viejo de la fila.
          ...(input.parsed.type === "reaction"
            ? {}
            : {
                status: "open" as const,
                attentionStartedAt: sql`CASE WHEN ${conversations.status} = 'resolved' THEN ${Math.floor(input.ts.getTime() / 1000)} ELSE ${conversations.attentionStartedAt} END`,
              }),
        })
        .where(eq(conversations.id, conv.id))
        .run();

      // Respuesta de formulario (WhatsApp Flow): además del mensaje, persiste una
      // fila estructurada para gestión/exportación.
      if (input.parsed.type === "flow") {
        recordFlowResponseSync(tx, {
          orgId: input.orgId,
          conversationId: conv.id,
          contactId: conv.contactId ?? null,
          phone: input.identity.phone ?? null,
          contactName: input.profileName ?? null,
          wamid: input.wamid ?? null,
          payloadJson: input.parsed.payloadJson,
          ts: input.ts,
        });
      }
    });
  } catch (e) {
    if (messageConflict) return { conversationId: conv.id, duplicate: true };
    throw e;
  }

  return { conversationId: conv.id, duplicate: false };
}

export async function recordOutboundMessage(
  db: DB,
  input: {
    orgId: string;
    conversationId: string;
    wamid: string | null;
    type: string;
    body: string | null;
    status?: "pending" | "sent" | "failed";
    errorMessage?: string | null;
    mediaId?: string | null;
    replyToWamid?: string | null;
    payloadJson?: string | null;
  },
): Promise<string> {
  const id = randomUUID();
  const now = new Date();
  try {
    await db.insert(messages).values({
      id,
      conversationId: input.conversationId,
      orgId: input.orgId,
      direction: "out",
      wamid: input.wamid,
      type: input.type,
      body: input.body,
      mediaId: input.mediaId ?? null,
      status: input.status ?? (input.wamid ? "sent" : "failed"),
      errorMessage: input.errorMessage ?? null,
      payloadJson: input.payloadJson ?? null,
      replyToWamid: input.replyToWamid ?? null,
      createdAt: now,
    });
  } catch (e) {
    // wamid ya registrado (carrera con el webhook o reintento): devuelve la fila existente.
    if (input.wamid && isUniqueViolation(e)) {
      const [existing] = await db
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.orgId, input.orgId), eq(messages.wamid, input.wamid)));
      if (existing) return existing.id;
    }
    throw e;
  }
  await db
    .update(conversations)
    .set({ lastMessageAt: now })
    .where(eq(conversations.id, input.conversationId));
  return id;
}

export async function updateMessageStatusByWamid(
  db: DB,
  orgId: string,
  wamid: string,
  status: "sent" | "delivered" | "read" | "failed",
  errorMessage?: string,
): Promise<boolean> {
  const [cur] = await db
    .select({ id: messages.id, status: messages.status })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.wamid, wamid)));
  // false = la fila aún no existe (el status llegó antes que el mensaje): el
  // llamador debe liberar el gate de idempotencia para poder reintentar.
  if (!cur) return false;
  // No retroceder: los webhooks de Meta llegan desordenados.
  if (!shouldAdvanceStatus(cur.status, status)) return true;
  await db
    .update(messages)
    .set({ status, errorMessage: errorMessage ?? null })
    .where(eq(messages.id, cur.id));
  return true;
}

export async function setConversationStatus(
  db: DB,
  orgId: string,
  conversationId: string,
  status: "open" | "resolved",
): Promise<void> {
  await db
    .update(conversations)
    .set({
      status,
    })
    .where(
      and(eq(conversations.id, conversationId), eq(conversations.orgId, orgId)),
    );
}

export async function markConversationRead(
  db: DB,
  orgId: string,
  conversationId: string,
): Promise<void> {
  await db
    .update(conversations)
    .set({
      unreadCount: 0,
    })
    .where(
      and(eq(conversations.id, conversationId), eq(conversations.orgId, orgId)),
    );
}

export type ConversationListItem = {
  id: string;
  phone: string | null;
  bsuid: string | null;
  username: string | null;
  contactName: string | null;
  preview: string | null;
  previewDirection: "in" | "out" | null;
  /** Tipo del último mensaje (image, audio, ...): para el texto de respaldo del preview. */
  previewType: string | null;
  lastMessageAt: Date;
  lastIncomingAt: Date | null;
  unreadCount: number;
  status: "open" | "resolved";
  agentPaused: boolean;
  agentTypingUntil: Date | null;
};

type FiltrosBandeja = {
  q?: string;
  unreadOnly?: boolean;
  status?: "open" | "resolved" | "all";
  agent?: "ia" | "humano" | "all";
  labelId?: string;
};

/**
 * Una página de la bandeja, de la más reciente hacia atrás. El cursor es el
 * último chat de la página anterior (fecha + id para desempatar).
 */
export async function listConversationsPage(
  db: DB,
  orgId: string,
  opts: FiltrosBandeja & { limit?: number; cursor?: CursorBandeja | null } = {},
): Promise<{ items: ConversationListItem[]; nextCursor: CursorBandeja | null }> {
  const limit = opts.limit ?? CHATS_POR_PAGINA;
  const filas = await listConversations(db, orgId, { ...opts, limit: limit + 1 });
  const items = filas.slice(0, limit);
  const ultimo = items[items.length - 1];
  return {
    items,
    nextCursor:
      filas.length > limit && ultimo
        ? { lastMessageAt: ultimo.lastMessageAt.getTime(), id: ultimo.id }
        : null,
  };
}

export async function listConversations(
  db: DB,
  orgId: string,
  opts: FiltrosBandeja & { limit?: number; cursor?: CursorBandeja | null } = {},
): Promise<ConversationListItem[]> {
  const conditions: SQL<unknown>[] = [eq(conversations.orgId, orgId)];

  if (opts.cursor) {
    // last_message_at se guarda en segundos (mode "timestamp").
    const t = new Date(opts.cursor.lastMessageAt);
    const despues = or(
      lt(conversations.lastMessageAt, t),
      and(eq(conversations.lastMessageAt, t), lt(conversations.id, opts.cursor.id)),
    );
    if (despues) conditions.push(despues);
  }

  const statusFilter = opts.status ?? "open";
  if (statusFilter === "open" || statusFilter === "resolved") {
    conditions.push(eq(conversations.status, statusFilter));
  }

  if (opts.unreadOnly) {
    conditions.push(gt(conversations.unreadCount, 0));
  }

  if (opts.q) {
    const qLower = `%${(opts.q ?? "").toLowerCase()}%`;
    // Incluye username: quien adoptó un username no tiene teléfono que buscar,
    // así que sin esto su conversación sería inencontrable desde el buscador.
    const orCondition = or(
      like(sql`lower(${contacts.name})`, qLower),
      like(sql`lower(${conversations.phone})`, qLower),
      like(sql`lower(${conversations.username})`, qLower),
    );
    // Teléfono: compara solo dígitos para que "300 123" encuentre +57300123…
    const digitos = (opts.q ?? "").replace(/\D/g, "");
    const porTelefono =
      digitos.length >= 3 && /^[\d\s+\-().]+$/.test(opts.q ?? "")
        ? like(
            sql`replace(replace(replace(replace(replace(${conversations.phone}, '+', ''), ' ', ''), '-', ''), '(', ''), ')', '')`,
            `%${digitos}%`,
          )
        : undefined;
    const todas = porTelefono ? or(orCondition, porTelefono) : orCondition;
    if (todas) {
      conditions.push(todas);
    }
  }

  if (opts.agent === "ia") conditions.push(eq(conversations.agentPaused, false));
  if (opts.agent === "humano")
    conditions.push(eq(conversations.agentPaused, true));

  if (opts.labelId) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM ${conversationLabelLinks} WHERE ${conversationLabelLinks.conversationId} = ${conversations.id} AND ${conversationLabelLinks.labelId} = ${opts.labelId})`,
    );
  }

  return db
    .select({
      id: conversations.id,
      phone: conversations.phone,
      bsuid: conversations.bsuid,
      username: conversations.username,
      contactName: contacts.name,
      lastMessageAt: conversations.lastMessageAt,
      lastIncomingAt: conversations.lastIncomingAt,
      unreadCount: conversations.unreadCount,
      status: conversations.status,
      agentPaused: conversations.agentPaused,
      agentTypingUntil: conversations.agentTypingUntil,
      preview: sql<
        string | null
      >`(SELECT ${messages.body} FROM ${messages} WHERE ${messages.conversationId} = ${conversations.id} ORDER BY ${messages.createdAt} DESC LIMIT 1)`,
      previewDirection: sql<
        "in" | "out" | null
      >`(SELECT ${messages.direction} FROM ${messages} WHERE ${messages.conversationId} = ${conversations.id} ORDER BY ${messages.createdAt} DESC LIMIT 1)`,
      previewType: sql<
        string | null
      >`(SELECT ${messages.type} FROM ${messages} WHERE ${messages.conversationId} = ${conversations.id} ORDER BY ${messages.createdAt} DESC LIMIT 1)`,
    })
    .from(conversations)
    .leftJoin(contacts, eq(conversations.contactId, contacts.id))
    .where(and(...conditions))
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id))
    .limit(opts.limit ?? -1);
}

export async function getThread(
  db: DB,
  orgId: string,
  conversationId: string,
  opts: { limite?: number } = {},
) {
  const conv = (
    await db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          eq(conversations.orgId, orgId),
        ),
      )
  )[0];
  if (!conv) return null;
  // Con límite se traen los últimos N (uno más, para saber si hay anteriores)
  // y se devuelven en orden cronológico.
  const filas = opts.limite
    ? (
        await db
          .select()
          .from(messages)
          .where(eq(messages.conversationId, conversationId))
          .orderBy(desc(messages.createdAt), desc(messages.id))
          .limit(opts.limite + 1)
      ).reverse()
    : await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conversationId))
        .orderBy(messages.createdAt);
  const hayAnteriores = !!opts.limite && filas.length > opts.limite;
  const msgs = hayAnteriores ? filas.slice(1) : filas;
  const desde = hayAnteriores ? msgs[0]?.createdAt : undefined;
  const contact = conv.contactId
    ? (
        await db.select().from(contacts).where(eq(contacts.id, conv.contactId))
      )[0]
    : null;
  const wamids = msgs.map((m) => m.wamid).filter((w): w is string => !!w);
  const reactions = await getReactionsForMessages(db, orgId, wamids);
  const reactionsByWamid: Record<
    string,
    { direction: "in" | "out"; emoji: string }[]
  > = {};
  for (const [k, v] of reactions) reactionsByWamid[k] = v;
  // Notas y llamadas de antes del primer mensaje cargado quedan con él.
  const enVentana = <T extends { createdAt: Date }>(x: T) => !desde || x.createdAt >= desde;
  const notes = (await listNotes(db, orgId, conversationId)).filter(enVentana);

  // Resolve quotes: build wamid -> message map and resolve each quote
  const msgsByWamid = new Map<string | null, (typeof msgs)[0]>();
  for (const m of msgs) {
    if (m.wamid) {
      msgsByWamid.set(m.wamid, m);
    }
  }
  const quotes: Record<string, { label: string; direction: "in" | "out" }> = {};
  for (const msg of msgs) {
    if (msg.replyToWamid) {
      const quoted = msgsByWamid.get(msg.replyToWamid);
      if (quoted) {
        quotes[msg.id] = {
          label: replyLabelForQuote(quoted),
          direction: quoted.direction,
        };
      } else {
        quotes[msg.id] = { label: "Mensaje", direction: "in" };
      }
    }
  }

  const callRows = (await getCallsForConversation(db, orgId, conversationId)).filter(enVentana);

  return {
    conversation: conv,
    messages: msgs,
    hayAnteriores,
    contact: contact ?? null,
    reactions: reactionsByWamid,
    notes,
    quotes,
    calls: callRows,
  };
}

function replyLabelForQuote(message: typeof messages.$inferSelect): string {
  switch (message.type) {
    case "text":
      return (message.body || "").slice(0, 60);
    case "image":
      return "Imagen";
    case "video":
      return "Video";
    case "audio":
      return "Nota de voz";
    case "sticker":
      return "Sticker";
    case "document":
      return message.body || "Documento";
    case "template":
      return "Plantilla";
    case "interactive":
    case "button":
    case "flow":
      return (message.body || "").slice(0, 60);
    default:
      return (message.body || "").slice(0, 60) || `[${message.type}]`;
  }
}

export async function getLastInboundWamid(
  db: DB,
  orgId: string,
  conversationId: string,
): Promise<string | null> {
  const row = (
    await db
      .select({ wamid: messages.wamid })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversationId),
          eq(messages.orgId, orgId),
          eq(messages.direction, "in"),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(1)
  )[0];
  return row?.wamid ?? null;
}
