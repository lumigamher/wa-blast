import { NextResponse } from "next/server";
import { db } from "@/lib/db/client";
import { verifyWebhookToken } from "@/lib/webhook/verify";
import { identityFromWebhook, verifyMetaSignature, webhookPayloadSchema } from "@/lib/meta/webhook";
import { recordUnauthenticatedDrop, recordWebhookDrop } from "@/lib/meta/webhook-drops";
import { StatusNotFoundYet, handleInboundMessage, handleStatusEvent, handleCallEvent, handleCallPermissionReply } from "@/lib/meta/webhook-handlers";
import { forwardWebhook } from "@/lib/meta/forward";
import { resolveOrgByPhoneId } from "@/lib/org/resolve-by-phone-id";

export const runtime = "nodejs";

/** Los webhooks de Meta son pequeños; algo mayor a 1 MB no es de Meta. */
export const MAX_WEBHOOK_BODY_BYTES = 1_000_000;

type OrgSettings = NonNullable<Awaited<ReturnType<typeof resolveOrgByPhoneId>>>;

/** phone_number_id del primer change, leído sin validar (solo para ubicar la org que debe firmar). */
function loosePhoneId(raw: unknown, entryIdx = 0, changeIdx = 0): string | undefined {
  const v = (raw as { entry?: { changes?: { value?: { metadata?: { phone_number_id?: unknown } } }[] }[] } | null)
    ?.entry?.[entryIdx]?.changes?.[changeIdx]?.value?.metadata?.phone_number_id;
  return typeof v === "string" ? v : undefined;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (mode !== "subscribe" || !token || !challenge) {
    return new NextResponse("bad request", { status: 400 });
  }

  try {
    // Verifica token y estampa webhookVerifiedAt pasivamente
    await verifyWebhookToken(db, token);
  } catch {
    return new NextResponse("forbidden", { status: 403 });
  }

  return new NextResponse(challenge, { status: 200 });
}

export async function POST(req: Request) {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_WEBHOOK_BODY_BYTES) return new NextResponse("payload too large", { status: 413 });
  const rawBody = await req.text();
  if (rawBody.length > MAX_WEBHOOK_BODY_BYTES) return new NextResponse("payload too large", { status: 413 });
  const sigHeader = req.headers.get("x-hub-signature-256");

  // Meta exige 200 en todos los casos: cualquier otra cosa provoca reintentos en
  // bucle y termina desactivando el webhook. Pero un 200 sin rastro es cómo se
  // perdían los mensajes de usuarios con username, así que todo descarte queda
  // registrado y visible en /salud. Solo se guarda el cuerpo cuando la firma ya
  // fue verificada: antes de eso cualquiera puede mandar basura.
  let raw: unknown;
  try {
    raw = JSON.parse(rawBody);
  } catch {
    await recordUnauthenticatedDrop(db, "JSON inválido (sin firma verificada)");
    return NextResponse.json({ ok: true }, { status: 200 });
  }

  const phoneId = loosePhoneId(raw);
  if (!phoneId) {
    await recordUnauthenticatedDrop(db, "payload sin phone_number_id (sin firma verificada)");
    return NextResponse.json({ ok: true });
  }

  const settings = await resolveOrgByPhoneId(db, phoneId);
  if (!settings) {
    await recordUnauthenticatedDrop(db, `número sin organización: ${phoneId.slice(0, 40)}`);
    return NextResponse.json({ ok: true });
  }
  if (!settings.metaAppSecret) {
    await recordUnauthenticatedDrop(db, `organización sin App Secret: ${settings.orgId}`);
    return NextResponse.json({ ok: true });
  }

  if (!verifyMetaSignature(rawBody, sigHeader, settings.metaAppSecret)) {
    return new NextResponse("unauthorized", { status: 401 });
  }

  // Desde aquí la firma es válida: ya se puede guardar el cuerpo para diagnóstico.
  const parsed = webhookPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    await recordWebhookDrop(db, { reason: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), rawBody });
    return NextResponse.json({ ok: true }, { status: 200 });
  }

  // Un lote puede traer changes de otro número: solo se procesan con la org que firmó. Si el
  // phone_number_id es de otra org, se resuelve aparte y su App Secret debe validar la MISMA firma.
  const resolved = new Map<string, OrgSettings | null>([[phoneId, settings]]);
  async function orgForChange(changePhoneId: string | undefined): Promise<OrgSettings | null> {
    if (!changePhoneId) return settings;
    if (resolved.has(changePhoneId)) return resolved.get(changePhoneId) ?? null;
    let other: OrgSettings | null = null;
    const cand = await resolveOrgByPhoneId(db, changePhoneId);
    if (cand?.metaAppSecret && verifyMetaSignature(rawBody, sigHeader, cand.metaAppSecret)) other = cand;
    resolved.set(changePhoneId, other);
    if (!other) await recordUnauthenticatedDrop(db, `change de otro número sin firma válida: ${changePhoneId.slice(0, 40)}`);
    return other;
  }

  let retryable = false;
  // Falso si algún change del lote es de otra org o no validó su firma.
  let soloEstaOrg = true;
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      const v = change.value;
      const org = await orgForChange(v.metadata?.phone_number_id);
      if (org?.orgId !== settings.orgId) soloEstaOrg = false;
      if (!org) continue;
      if (v.statuses) {
        for (const s of v.statuses) {
          try {
            await handleStatusEvent(db, org.orgId, s);
          } catch (e) {
            // Status que llegó antes de guardarse el mensaje: se sigue con el resto del lote
            // y se responde 500 al final para que Meta reintente.
            if (e instanceof StatusNotFoundYet) retryable = true;
            else throw e;
          }
        }
      }
      if (v.messages) {
        const profileName = v.contacts?.[0]?.profile?.name ?? null;
        for (const m of v.messages) {
          // Reply al permiso de llamada (forma exacta a verificar contra doc Meta; parseo tolerante).
          const inter = (m as Record<string, unknown>).interactive as
            | { type?: string; call_permission_reply?: { response?: string; expiration_timestamp?: number } }
            | undefined;
          const reply = inter?.call_permission_reply;
          if (inter?.type?.includes("call_permission") && reply?.response) {
            await handleCallPermissionReply(db, org.orgId, {
              fromPhone: String((m as Record<string, unknown>).from ?? ""),
              response: reply.response,
              expirationTs: reply.expiration_timestamp,
            });
            continue;
          }
          const identity = identityFromWebhook(m, v.contacts?.[0]);
          if (!identity.phone && !identity.bsuid) {
            // Sin identidad no hay a quién atribuirle el mensaje: se registra en
            // vez de perderlo, que es el punto de todo este cambio.
            await recordWebhookDrop(db, { reason: "mensaje sin from ni from_user_id", rawBody });
            continue;
          }
          await handleInboundMessage(db, org.orgId, m, org.optoutKeywords, profileName, identity);
        }
      }
      if (v.calls) {
        for (const c of v.calls) await handleCallEvent(db, org.orgId, c);
      }
    }
  }

  if (retryable) return new NextResponse("retry", { status: 500 });

  // El reenvío lleva el cuerpo firmado tal cual: si el lote trae changes de otra org no se
  // puede recortar sin romper la firma, y mandarlo entero filtraría datos de esa otra org.
  if (settings.forwardUrl && !soloEstaOrg) {
    console.warn(`[webhook] reenvío omitido: lote con changes de varias orgs (${settings.orgId})`);
  }
  if (settings.forwardUrl && soloEstaOrg) {
    const fwdHeaders: Record<string, string> = {};
    if (sigHeader) fwdHeaders["x-hub-signature-256"] = sigHeader;
    void forwardWebhook(fetch, settings.forwardUrl, rawBody, fwdHeaders).catch(() => {});
  }

  return NextResponse.json({ ok: true });
}
