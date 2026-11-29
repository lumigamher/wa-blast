import Link from "next/link";
import { db } from "@/lib/db/client";
import { getMemberRole, isAdminRole, requireOrg } from "@/lib/auth/session";
import { getAgentConfig } from "@/lib/agent/config";
import { resolveChatProvider } from "@/lib/ai/gateway/resolve";
import { AgentForm } from "./_form";

export const dynamic = "force-dynamic";

export default async function AgentePage() {
  const { orgId, session } = await requireOrg();
  const canEdit = isAdminRole(await getMemberRole(db, session.user.id, orgId));

  const config = await getAgentConfig(db, orgId);
  // Agente activo sin modelo o llave utilizables: cada mensaje escalaría a un humano.
  const gateway = config.enabled ? await resolveChatProvider(db, orgId) : null;

  return (
    <div className="space-y-4">
      {gateway && !gateway.ok ? (
        <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/10 dark:text-amber-200">
          <p className="font-medium">El agente está activo pero la IA no tiene un modelo o llave que sirva.</p>
          <p className="mt-1 text-xs">
            {gateway.error} Mientras tanto, cada conversación nueva pasará a una persona del equipo. Revisa{" "}
            <Link href="/configuracion/ia" className="underline">Configuración › IA</Link>.
          </p>
        </div>
      ) : null}
      {!canEdit && (
        <div role="note" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          Solo el dueño o un administrador puede cambiar esto. Puedes ver la configuración, pero no modificarla.
        </div>
      )}
      <fieldset disabled={!canEdit} className="min-w-0 border-0 p-0">
        <AgentForm config={config} />
      </fieldset>
    </div>
  );
}
