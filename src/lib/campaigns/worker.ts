import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { campaignRecipients, campaigns, templateCardMedia } from "@/lib/db/schema";
import { checkSubscriptionGate } from "@/lib/billing/gate";
import { normalizePhone } from "@/lib/contacts/phone";
import { isOptedOut } from "@/lib/optout/registry";
import { getOrgSettings } from "@/lib/org/settings";
import { sendTemplate, sendFlow } from "@/lib/meta/client";
import { buildSendComponents, type ComponentPlan, type FlowPlan } from "./component-plan";
import { TokenBucket } from "./rate-limit";
import { getOrCreateConversationByIdentity } from "@/lib/inbox/identity";
import { recordOutboundMessage } from "@/lib/inbox/store";
import { listTemplates, credsFromSettings } from "@/lib/meta/graph";
import type { ButtonSpec } from "@/lib/meta/types";
import { saveMediaAsset, publicMediaUrl } from "@/lib/media/store";

export interface SenderWorker {
  runCampaign(campaignId: string): Promise<void>;
}

/** Cada cuánto, como máximo, el bucle renueva el latido (campaigns.statusChangedAt). */
const HEARTBEAT_MS = 15_000;
/** Esperas ante 130429/131056 (límite de Meta): 2 s, 4 s, 8 s, máx 3 reintentos. */
const BACKOFF_MS = [2000, 4000, 8000];
const RATE_LIMIT_CODES = new Set([130429, 131056]);
/** Cada cuántas filas el bucle vuelve a leer el estado de la campaña (detener envío). */
const STATUS_CHECK_EVERY = 10;
/** Fallos seguidos con el mismo código global de Meta que detienen la campaña. */
export const BRAKE_THRESHOLD = 5;
/**
 * Errores de Meta que afectan a TODA la cuenta, no a un destinatario: seguir enviando
 * solo quema el límite y la reputación. Texto en español para el dueño del negocio.
 */
export const GLOBAL_ERROR_REASONS: Record<number, string> = {
  190: "La conexión con WhatsApp venció. Vuelve a conectar la cuenta en Configuración y reintenta.",
  131031: "Meta bloqueó la cuenta de WhatsApp. Revisa tu cuenta en Meta Business antes de volver a enviar.",
  132015: "Meta pausó esta plantilla por bajo desempeño. Usa otra plantilla.",
  132016: "Meta deshabilitó esta plantilla. Usa otra plantilla.",
  131042: "Hay un problema con el método de pago de tu cuenta de WhatsApp. Revísalo en Meta Business.",
  131048: "Meta está limitando los envíos de tu cuenta por posibles reportes de spam. Baja el ritmo y reintenta más tarde.",
  131056: "Meta limitó los envíos de tu cuenta por exceso de mensajes. Espera un rato y reintenta.",
};
export const SKIPPED_STOPPED_ERROR = "Envío detenido: no se envió";

export interface WorkerOptions {
  /** Espera inyectable para tests (por defecto, setTimeout real). */
  sleep?: (ms: number) => Promise<void>;
  /** Reloj inyectable para el latido (por defecto, Date.now). */
  now?: () => number;
}

type SendResult = { wamid: string } | { error: { code: number | string; message: string; type: string } };

export class InProcessSenderWorker implements SenderWorker {
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;

  constructor(private db: DB, opts: WorkerOptions = {}) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
  }

  /** Reintenta la misma fila con backoff mientras Meta responda límite de tasa. */
  private async withBackoff(send: () => Promise<SendResult>): Promise<SendResult> {
    let result = await send();
    for (const delay of BACKOFF_MS) {
      if (!("error" in result) || !RATE_LIMIT_CODES.has(Number(result.error.code))) break;
      await this.sleep(delay);
      result = await send();
    }
    return result;
  }

  async runCampaign(campaignId: string): Promise<void> {
    const [camp] = await this.db.select().from(campaigns).where(eq(campaigns.id, campaignId));
    if (!camp) throw new Error(`Campaign ${campaignId} not found`);

    // Cancelada (o ya terminada) antes de arrancar: no se toca.
    if (camp.status === "cancelled" || camp.status === "done" || camp.status === "failed") return;

    // Sin suscripción activa no se envía (cubre cron y campañas programadas).
    const gate = await checkSubscriptionGate(this.db, camp.orgId);
    if (!gate.ok) {
      await this.stopCampaign(campaignId, "failed", gate.error);
      return;
    }

    const settings = await getOrgSettings(this.db, camp.orgId);
    const bucket = new TokenBucket(settings.rateLimitMps, settings.rateLimitMps);

    const started = await this.db
      .update(campaigns)
      .set({ status: "sending", statusChangedAt: new Date(this.now()) })
      .where(and(eq(campaigns.id, campaignId), inArray(campaigns.status, ["draft", "queued", "sending"])))
      .returning({ id: campaigns.id });
    if (started.length === 0) return; // la cancelaron justo ahora
    let lastBeat = this.now();
    let processed = 0;
    let brakeCode: number | null = null;
    let brakeCount = 0;
    let stoppedReason: string | null = null;

    const pending = await this.db
      .select()
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, "pending")));

    // Fetch template metadata once for all recipients (templates are reused)
    let templateMetadata: Record<string, { bodyText: string; buttons: ButtonSpec[]; headerType?: string }> | null = null;
    // Plantilla ESTÁNDAR con header de media (imagen/video/doc): el plan estándar
    // no lleva el header → Meta rechaza con 132012. Persistimos la imagen aprobada
    // del template en el store público y armamos el componente header UNA vez por
    // campaña (el carrusel ya maneja su propio header con headerLink).
    let standardHeaderComponent: unknown | null = null;
    if (!camp.componentPlanJson || JSON.parse(camp.componentPlanJson).kind !== "flow") {
      try {
        const creds = credsFromSettings(settings);
        if (creds) {
          const templates = await listTemplates(creds);
          const template = templates.find((t) => t.name === camp.templateName);
          if (template) {
            // Extract body text and buttons from template components
            const bodyComp = template.components.find((c) => c.type === "BODY");
            const buttonsComp = template.components.find((c) => c.type === "BUTTONS");
            const headerComp = template.components.find((c) => c.type === "HEADER");

            const planKind = camp.componentPlanJson
              ? (JSON.parse(camp.componentPlanJson).kind as string)
              : "standard";
            const hdrFmt = String(headerComp?.format ?? "").toUpperCase();
            const handle = headerComp?.example?.header_handle?.[0];
            if (
              planKind !== "carousel" &&
              handle &&
              (hdrFmt === "IMAGE" || hdrFmt === "VIDEO" || hdrFmt === "DOCUMENT")
            ) {
              try {
                const r = await fetch(handle, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
                if (r.ok) {
                  const bytes = await r.arrayBuffer();
                  const mime =
                    (r.headers.get("content-type") ?? "").split(";")[0].trim() ||
                    (hdrFmt === "VIDEO"
                      ? "video/mp4"
                      : hdrFmt === "DOCUMENT"
                        ? "application/pdf"
                        : "image/jpeg");
                  const asset = await saveMediaAsset(this.db, {
                    orgId: camp.orgId,
                    bytes,
                    mime,
                  });
                  const link = publicMediaUrl(asset.id);
                  const key =
                    hdrFmt === "VIDEO" ? "video" : hdrFmt === "DOCUMENT" ? "document" : "image";
                  const mediaObj: Record<string, unknown> = { link };
                  if (key === "document") mediaObj.filename = "documento.pdf";
                  standardHeaderComponent = {
                    type: "header",
                    parameters: [{ type: key, [key]: mediaObj }],
                  };
                }
              } catch (e) {
                // best-effort: si no se puede preparar la imagen, se envía sin header
                console.warn("[campaign header media]", campaignId, (e as Error)?.message ?? String(e));
              }
            }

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

            templateMetadata = {
              [camp.templateName]: {
                bodyText: bodyComp?.text || "",
                buttons: buttonSpecs,
                headerType: headerComp?.format,
              },
            };
          }
        }
      } catch (e) {
        // Silently continue if template fetch fails; we'll use fallback body
        console.warn("[campaign template metadata]", campaignId, (e as Error)?.message ?? String(e));
      }
    }

    // Medios de las tarjetas del carrusel: una sola consulta por campaña.
    const cardMediaByIndex = new Map<number, string>();
    {
      const planOnce = camp.componentPlanJson ? (JSON.parse(camp.componentPlanJson) as { kind?: string }) : null;
      if (planOnce?.kind === "carousel") {
        try {
          const rows = await this.db
            .select()
            .from(templateCardMedia)
            .where(
              and(
                eq(templateCardMedia.orgId, camp.orgId),
                eq(templateCardMedia.templateName, camp.templateName),
                eq(templateCardMedia.templateLanguage, camp.templateLanguage),
              ),
            );
          for (const r of rows) if (!cardMediaByIndex.has(r.cardIndex)) cardMediaByIndex.set(r.cardIndex, r.assetId);
        } catch {
          // si falla, cada tarjeta usa su headerLink
        }
      }
    }

    for (const rec of pending) {
      // Detener envío / estado externo: se relee cada N filas y en cada latido.
      if (processed > 0 && processed % STATUS_CHECK_EVERY === 0) {
        const [cur] = await this.db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, campaignId));
        if (!cur || cur.status === "cancelled") break;
      }
      processed++;
      await bucket.take();

      // Latido: el cron solo recupera campañas con statusChangedAt vencido.
      if (this.now() - lastBeat >= HEARTBEAT_MS) {
        lastBeat = this.now();
        await this.db.update(campaigns).set({ statusChangedAt: new Date(lastBeat) }).where(eq(campaigns.id, campaignId));
        const [cur] = await this.db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, campaignId));
        if (!cur || cur.status === "cancelled") break;
      }

      // Reserva atómica de la fila: si otro worker (o un reintento del cron) ya la
      // tomó, no se envía dos veces.
      const reserved = await this.db
        .update(campaignRecipients)
        .set({ status: "sending" })
        .where(and(eq(campaignRecipients.id, rec.id), eq(campaignRecipients.status, "pending")))
        .returning({ id: campaignRecipients.id });
      if (reserved.length === 0) continue;

      const plan = camp.componentPlanJson ? JSON.parse(camp.componentPlanJson) as ComponentPlan : null;
      let result;

      // Cada destinatario va aislado: una fila corrupta (sin identidad, params
      // ilegibles, lo que sea) marca SOLO esa fila como fallida. Sin esto, la
      // excepción se escapaba del bucle y abortaba la campaña entera, dejando
      // sin enviar a todos los pendientes que venían detrás.
      try {
      // Opt-out al enviar: el contacto pudo darse de baja después de armar la campaña.
      // Se compara con el teléfono normalizado (E.164) y también con el crudo, y se mira
      // el registro de bajas además de contacts (cubre contactos borrados).
      const phoneNorm = rec.phone ? normalizePhone(rec.phone, settings.defaultCountry) : null;
      let baja = await isOptedOut(this.db, camp.orgId, { phone: phoneNorm ?? rec.phone, bsuid: rec.bsuid });
      if (!baja && phoneNorm && rec.phone && phoneNorm !== rec.phone) {
        baja = await isOptedOut(this.db, camp.orgId, { phone: rec.phone });
      }
      if (baja) {
        await this.db
          .update(campaignRecipients)
          .set({ status: "failed", error: "El contacto se dio de baja", sentAt: new Date() })
          .where(eq(campaignRecipients.id, rec.id));
        await this.db
          .update(campaigns)
          .set({ failed: sql`${campaigns.failed} + 1` })
          .where(eq(campaigns.id, campaignId));
        continue;
      }

      if (plan && plan.kind === "flow") {
        const flowPlan = plan as FlowPlan;
        result = await this.withBackoff(() => sendFlow(settings, {
          to: { phone: rec.phone, bsuid: rec.bsuid },
          flowId: flowPlan.flowId,
          cta: flowPlan.cta,
          bodyText: flowPlan.bodyText,
        }));
      } else {
        const params = JSON.parse(rec.params) as Record<string, string>;
        let components: unknown[];
        if (plan && (plan.kind === "standard" || plan.kind === "carousel")) {
          components = buildSendComponents(plan, params);
        } else {
          components =
            Object.keys(params).length > 0
              ? [{ type: "body", parameters: Object.values(params).map((v) => ({ type: "text", text: v })) }]
              : [];
        }
        // Plantilla estándar con header de media → anteponer el header resuelto
        // (el carrusel arma su header dentro de buildSendComponents).
        if (standardHeaderComponent && (!plan || plan.kind === "standard")) {
          components = [standardHeaderComponent, ...components];
        }

        result = await this.withBackoff(() => sendTemplate(settings, {
          to: { phone: rec.phone, bsuid: rec.bsuid },
          templateName: camp.templateName,
          language: camp.templateLanguage,
          components,
        }));
      }

      const now = new Date();
      if ("error" in result) {
        await this.db
          .update(campaignRecipients)
          .set({ status: "failed", error: `${result.error.type}: ${result.error.message}`, sentAt: now })
          .where(eq(campaignRecipients.id, rec.id));
        await this.db
          .update(campaigns)
          .set({ failed: sql`${campaigns.failed} + 1` })
          .where(eq(campaigns.id, campaignId));
        // Freno de emergencia: N fallos seguidos con el mismo código global.
        const code = Number(result.error.code);
        if (code in GLOBAL_ERROR_REASONS) {
          brakeCount = brakeCode === code ? brakeCount + 1 : 1;
          brakeCode = code;
          if (brakeCount >= BRAKE_THRESHOLD) {
            stoppedReason = GLOBAL_ERROR_REASONS[code];
            break;
          }
        } else {
          brakeCode = null;
          brakeCount = 0;
        }
      } else {
        brakeCode = null;
        brakeCount = 0;
        // Campaign send succeeded; record it in inbox (best-effort, don't block on failure)
        try {
          const conv = await getOrCreateConversationByIdentity(this.db, camp.orgId, { phone: rec.phone, bsuid: rec.bsuid }, now);
          const params = JSON.parse(rec.params) as Record<string, string>;

          let payloadJson: string | null = null;
          if (plan && plan.kind === "flow") {
            const flowPlan = plan as FlowPlan;
            payloadJson = JSON.stringify({
              kind: "flow",
              flowId: flowPlan.flowId,
              cta: flowPlan.cta,
              bodyText: flowPlan.bodyText,
            });
          } else if (plan && plan.kind === "carousel") {
            // Build carousel payload with card details
            type CarouselPlanType = {
              kind: "carousel";
              bodyVarKeys: string[];
              cards: Array<{
                headerFormat: "IMAGE" | "VIDEO";
                headerLink: string;
                bodyVarKeys: string[];
                buttons: Array<{ type: "URL" | "QUICK_REPLY" | "PHONE_NUMBER"; dynamicUrlSuffixKey?: string }>;
              }>;
            };
            const carouselPlan = plan as CarouselPlanType;

            // Render main body text with params
            let mainBodyText = "";
            if (carouselPlan.bodyVarKeys && carouselPlan.bodyVarKeys.length > 0) {
              const paramValues = Object.values(params);
              mainBodyText = paramValues[0] || "";
            }

            // Build cards with rendered body text and media URLs
            const cards = await Promise.all(
              carouselPlan.cards.map(async (card, cardIdx) => {
                // Render card body text: card body uses params like "card.0.body.1"
                let cardBodyText = "";
                if (card.bodyVarKeys && card.bodyVarKeys.length > 0) {
                  // Map "card.0.body.1" -> extract the value from params
                  for (const varKey of card.bodyVarKeys) {
                    if (varKey in params) {
                      cardBodyText = params[varKey];
                      break;
                    }
                  }
                }

                // Media: primero la tabla templateCardMedia (precargada), si no el headerLink.
                const assetId = cardMediaByIndex.get(cardIdx);
                const mediaUrl: string | undefined = assetId ? `/api/inbox/media/${assetId}` : card.headerLink;

                return {
                  bodyText: cardBodyText,
                  mediaUrl,
                  buttons: card.buttons.map((btn) => ({
                    type: btn.type,
                    text: "", // Button text would come from template metadata; not populated here
                  })),
                };
              })
            );

            payloadJson = JSON.stringify({
              kind: "carousel",
              bodyText: mainBodyText,
              cards,
            });
          } else if (templateMetadata && camp.templateName in templateMetadata) {
            const tmpl = templateMetadata[camp.templateName];
            // Substitute params into body text: {{1}}, {{2}}, etc.
            let renderedBody = tmpl.bodyText;
            const paramValues = Object.values(params);
            for (let i = 0; i < paramValues.length; i++) {
              // Con función: "$&" o "$1" en un valor no se interpretan como patrones.
              renderedBody = renderedBody.replace(`{{${i + 1}}}`, () => paramValues[i]);
            }

            payloadJson = JSON.stringify({
              kind: "template",
              templateName: camp.templateName,
              language: camp.templateLanguage,
              headerType: tmpl.headerType,
              bodyText: renderedBody,
              buttons: tmpl.buttons,
            });
          }

          const messageBody = payloadJson
            ? JSON.parse(payloadJson).bodyText || `[plantilla ${camp.templateName}]`
            : `[plantilla ${camp.templateName}]`;

          await recordOutboundMessage(this.db, {
            orgId: camp.orgId,
            conversationId: conv.id,
            wamid: result.wamid,
            type: plan && plan.kind === "flow" ? "flow" : "template",
            body: messageBody,
            status: "sent",
            payloadJson,
          });
        } catch (e) {
          // Silently continue if inbox recording fails; campaign send already succeeded
          console.warn("[campaign inbox recording]", campaignId, (e as Error)?.message ?? String(e));
        }

        await this.db
          .update(campaignRecipients)
          .set({ status: "sent", wamid: result.wamid, sentAt: now })
          .where(eq(campaignRecipients.id, rec.id));
        await this.db
          .update(campaigns)
          .set({ sent: sql`${campaigns.sent} + 1` })
          .where(eq(campaigns.id, campaignId));
      }
      } catch (e) {
        // Ver el comentario de arriba: el fallo se contiene en esta fila.
        const motivo = e instanceof Error ? e.message : "error desconocido";
        console.warn("[campaign recipient]", campaignId, rec.id, motivo);
        await this.db
          .update(campaignRecipients)
          .set({ status: "failed", error: motivo, sentAt: new Date() })
          .where(eq(campaignRecipients.id, rec.id))
          .catch(() => {});
        await this.db
          .update(campaigns)
          .set({ failed: sql`${campaigns.failed} + 1` })
          .where(eq(campaigns.id, campaignId))
          .catch(() => {});
      }
    }

    if (stoppedReason) {
      await this.stopCampaign(campaignId, "failed", stoppedReason);
      return;
    }
    // Solo pasa a done si NO la cancelaron mientras tanto.
    await this.db
      .update(campaigns)
      .set({ status: "done", statusChangedAt: new Date() })
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "sending")));
  }

  /**
   * Detiene la campaña con un motivo legible y deja las filas sin enviar en "skipped"
   * (recipient.status es texto libre; "skipped" = no se intentó). No cuenta como fallido.
   */
  private async stopCampaign(campaignId: string, status: "failed" | "cancelled", reason: string): Promise<void> {
    this.db.transaction((tx) => {
      tx.update(campaignRecipients)
        .set({ status: "skipped", error: SKIPPED_STOPPED_ERROR })
        .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, "pending")))
        .run();
      tx.update(campaigns)
        .set({ status, statusReason: reason, statusChangedAt: new Date() })
        .where(and(eq(campaigns.id, campaignId), inArray(campaigns.status, ["draft", "queued", "sending"])))
        .run();
    });
  }
}

let _singleton: InProcessSenderWorker | null = null;
export function getWorker(db: DB): SenderWorker {
  if (!_singleton) _singleton = new InProcessSenderWorker(db);
  return _singleton;
}
