import { getAgentConfig } from "@/lib/agent/config";
import { isPaused } from "@/lib/agent/pause";
import { metaReadRequest } from "@/lib/agent/read-receipt";
import type { DB } from "@/lib/db/client";
import { markRead } from "@/lib/meta/client";
import { getOrgSettings } from "@/lib/org/settings";
import { getLastInboundWamid } from "./store";

/**
 * Recibos de leído que dispara la bandeja (el equipo), no el agente.
 *
 * Una conversación está «en manos del equipo» cuando la IA está pausada en ella
 * (escaló, un humano respondió o la pausaron a mano) o cuando la IA está apagada
 * para toda la org. Ahí abrir el chat NO marca leído en WhatsApp: el cliente no
 * debe ver palomitas azules sin respuesta. El leído se manda cuando alguien del
 * equipo responde. Todo respeta el interruptor general «Marcar como leído».
 *
 * Nada de esto toca el contador interno de no leídos de la bandeja.
 */
async function enManosDelEquipo(db: DB, enabled: boolean, conversationId: string): Promise<boolean> {
  if (!enabled) return true;
  return isPaused(db, conversationId);
}

/** Al abrir el chat en la bandeja. Best-effort: nunca lanza. */
export async function leidoAlAbrirChat(db: DB, orgId: string, conversationId: string): Promise<void> {
  try {
    const config = await getAgentConfig(db, orgId);
    if (await enManosDelEquipo(db, config.enabled, conversationId)) return;
    const req = metaReadRequest(config, { wantTyping: true });
    if (!req) return;
    const wamid = await getLastInboundWamid(db, orgId, conversationId);
    if (!wamid) return;
    await markRead(await getOrgSettings(db, orgId), { wamid, typing: req.typing });
  } catch {
    // El leído interno ya quedó; el recibo a Meta es opcional.
  }
}

/**
 * Tras una respuesta del equipo enviada con éxito. Marca leído el último
 * entrante (Meta marca también los anteriores). Sin typing: la respuesta ya salió.
 * Best-effort: nunca lanza.
 */
export async function leidoTrasRespuestaDelEquipo(db: DB, orgId: string, conversationId: string): Promise<void> {
  try {
    const req = metaReadRequest(await getAgentConfig(db, orgId), { wantTyping: false });
    if (!req) return;
    const wamid = await getLastInboundWamid(db, orgId, conversationId);
    if (!wamid) return;
    await markRead(await getOrgSettings(db, orgId), { wamid, typing: false });
  } catch {
    // El mensaje ya salió; el recibo a Meta es opcional.
  }
}
