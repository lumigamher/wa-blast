import { displayIdentity } from "@/lib/inbox/display-identity";
import { formatPhoneDisplay } from "@/lib/format/phone-display";
import { requireModuleAccess } from "@/lib/billing/require-module";
import { notFound } from "next/navigation";
import { requireOrg } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { listNotes } from "@/lib/inbox/notes";
import { listQuickReplies } from "@/lib/inbox/quick-replies";
import { listStickers } from "@/lib/inbox/stickers";
import {
  getThread,
  markConversationRead,
} from "@/lib/inbox/store";
import { isWindowOpen, windowHoursLeft } from "@/lib/inbox/window";
import { MENSAJES_POR_CHAT, limiteMensajes } from "@/lib/inbox/paginacion";
import { credsFromSettings, listTemplates } from "@/lib/meta/graph";
import type { WhatsAppTemplate } from "@/lib/meta/types";
import { getOrgSettings } from "@/lib/org/settings";
import { extractVariables } from "@/lib/templates";
import { getAgentConfig } from "@/lib/agent/config";
import { getConversationLabels, listLabels } from "@/lib/inbox/labels";
import { Poller } from "../../_components/poller";
import { CallButton } from "@/app/(app)/_components/call-button";
import { ContactAvatar } from "@/app/(app)/inbox/_components/contact-avatar";
import { ContactInfoToggle } from "./_components/contact-panel";
import { leerListasFicha } from "@/lib/agent/customer/profile";
import { ConversationSearch } from "./_components/conversation-search";
import { MarkReadOnOpen } from "./_components/mark-read-on-open";
import { ResolveButton } from "./_components/resolve-button";
import { ThreadAndComposer } from "./_components/thread-and-composer";
import { AgentBadge } from "../../_components/agent-badge";
import { LabelChips } from "../../_components/label-chips";
import { AgentControls } from "./_components/agent-controls";
import { LabelPopover } from "./_components/label-popover";

export const dynamic = "force-dynamic";

export default async function InboxThreadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireModuleAccess("inbox");
  const { id: conversationId } = await params;
  const sp = await searchParams;
  const { orgId } = await requireOrg();

  // Solo los últimos mensajes: un chat de miles no se baja entero en cada
  // refresco. "Ver mensajes anteriores" sube ?mensajes= de a MENSAJES_POR_CHAT.
  const limite = limiteMensajes(sp.mensajes);
  const thread = await getThread(db, orgId, conversationId, { limite });
  if (!thread) notFound();

  // Mark as read server-side
  await markConversationRead(db, orgId, conversationId);

  // Get approved templates
  const settings = await getOrgSettings(db, orgId);
  const creds = credsFromSettings(settings);
  const allTemplates = creds ? await listTemplates(creds).catch(() => []) : [];
  const approvedTemplates = allTemplates
    .filter((t: WhatsAppTemplate) => t.status === "APPROVED")
    .map((t: WhatsAppTemplate) => ({
      name: t.name,
      language: t.language,
      bodyText: (
        t.components.find((c) => c.type === "BODY")?.text ?? ""
      ).substring(0, 100),
      varCount: extractVariables(t).length,
    }));

  // Get agent config and labels
  const agentConfig = await getAgentConfig(db, orgId);
  const allLabels = await listLabels(db, orgId);
  const currentLabels = await getConversationLabels(db, orgId, conversationId);

  // Get quick replies
  const quickReplies = await listQuickReplies(db, orgId);

  // Get stickers
  const stickers = await listStickers(db, orgId);

  // Notes are now fetched in getThread, but we keep this for the contact panel
  const contactPanelNotes = await listNotes(db, orgId, conversationId);

  // Último entrante: cuando cambia, el chat abierto se vuelve a marcar leído.
  const lastInboundId =
    [...thread.messages].reverse().find((m) => m.direction === "in")?.wamid ??
    [...thread.messages].reverse().find((m) => m.direction === "in")?.id ??
    null;

  const windowOpen = isWindowOpen(thread.conversation.lastIncomingAt);

  // Determine if agent is typing
  const agentTyping = !!(thread.conversation.agentTypingUntil && new Date(thread.conversation.agentTypingUntil) > new Date());

  return (
    <div className="relative flex min-w-0 flex-1 min-h-0 flex-col border rounded-lg bg-card overflow-hidden m-3">
      {/* Header */}
      <div className="min-w-0 px-4 py-3 border-b bg-card space-y-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-2">
          <div className="flex min-w-0 flex-1 basis-48 items-center gap-2.5">
            <ContactAvatar
              seed={thread.conversation.phone ?? thread.conversation.bsuid}
              name={thread.contact?.name}
              size={40}
            />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <div className="font-semibold text-sm truncate">
                  {displayIdentity({
                    name: thread.contact?.name,
                    username: thread.conversation.username,
                    phone: thread.conversation.phone,
                    bsuid: thread.conversation.bsuid,
                  })}
                </div>
                {agentConfig.enabled && (
                  <AgentBadge
                    agentEnabled={agentConfig.enabled}
                    agentPaused={thread.conversation.agentPaused}
                  />
                )}
              </div>
              <div className="text-xs text-muted-foreground truncate">
                WhatsApp ·{" "}
                {formatPhoneDisplay(thread.conversation.phone) ||
                  displayIdentity({
                    username: thread.conversation.username,
                    bsuid: thread.conversation.bsuid,
                  })}
              </div>
              {currentLabels.length > 0 && (
                <div className="mt-1.5">
                  <LabelChips labels={currentLabels} />
                </div>
              )}
            </div>
          </div>
          <div className="hidden md:flex flex-wrap items-center justify-end gap-2 ml-auto min-w-0 max-w-full">
            <ConversationSearch />
            {thread.contact?.id && (
              <CallButton
                iconOnly
                contactId={thread.contact.id}
                name={thread.contact?.name}
                phone={thread.conversation.phone}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
              />
            )}
            <div className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs whitespace-nowrap">
              <span
                className={`size-1.5 rounded-full ${
                  windowOpen ? "bg-emerald-500" : "bg-amber-500"
                }`}
                aria-hidden
              />
              <span
                className={
                  windowOpen
                    ? "text-emerald-700 dark:text-emerald-400"
                    : "text-amber-700 dark:text-amber-400"
                }
              >
                {windowOpen && thread.conversation.lastIncomingAt
                  ? `Ventana abierta · ${windowHoursLeft(thread.conversation.lastIncomingAt)} h`
                  : windowOpen
                    ? "Ventana abierta"
                    : "Ventana cerrada"}
              </span>
            </div>
            {agentConfig.enabled && (
              <AgentControls
                conversationId={conversationId}
                agentEnabled={agentConfig.enabled}
                agentPaused={thread.conversation.agentPaused}
              />
            )}
            <ResolveButton
              conversationId={conversationId}
              resolved={thread.conversation.status === "resolved"}
            />
            <LabelPopover
              conversationId={conversationId}
              allLabels={allLabels}
              currentLabelIds={currentLabels.map((l) => l.id)}
            />
            <ContactInfoToggle
              conversationId={conversationId}
              contact={thread.contact}
              contactId={thread.contact?.id ?? null}
              phone={thread.conversation.phone}
              notes={contactPanelNotes}
              ficha={
                thread.contact
                  ? {
                      ciudad: thread.contact.city ?? null,
                      email: thread.contact.email ?? null,
                      ...leerListasFicha(thread.contact.dataJson),
                    }
                  : null
              }
            />
          </div>
          <div className="md:hidden flex items-center gap-2 ml-auto flex-shrink-0">
            {thread.contact?.id && (
              <CallButton
                iconOnly
                contactId={thread.contact.id}
                name={thread.contact?.name}
                phone={thread.conversation.phone}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
              />
            )}
            <ResolveButton
              conversationId={conversationId}
              resolved={thread.conversation.status === "resolved"}
            />
            <ContactInfoToggle
              conversationId={conversationId}
              contact={thread.contact}
              contactId={thread.contact?.id ?? null}
              phone={thread.conversation.phone}
              notes={contactPanelNotes}
            />
          </div>
        </div>

      </div>

      {/* Messages and Composer */}
      <ThreadAndComposer
        conversationId={conversationId}
        messages={thread.messages}
        windowOpen={windowOpen}
        templates={approvedTemplates}
        quickReplies={quickReplies}
        stickers={stickers}
        reactions={thread.reactions}
        notes={thread.notes}
        quotes={thread.quotes}
        calls={thread.calls}
        agentTyping={agentTyping}
        anteriores={thread.hayAnteriores ? { href: hrefAnteriores(conversationId, sp, limite) } : null}
      />

      <MarkReadOnOpen conversationId={conversationId} lastInboundId={lastInboundId} />
      <Poller />
    </div>
  );
}

function hrefAnteriores(
  conversationId: string,
  sp: Record<string, string | string[] | undefined>,
  limite: number,
): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (typeof v === "string") params.set(k, v);
  }
  params.set("mensajes", String(limite + MENSAJES_POR_CHAT));
  return `/inbox/${conversationId}?${params.toString()}`;
}
