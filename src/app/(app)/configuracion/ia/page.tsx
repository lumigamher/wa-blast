import { db } from "@/lib/db/client";
import { getMemberRole, isAdminRole, requireOrg } from "@/lib/auth/session";
import { getGatewayConfig } from "@/lib/ai/gateway/config";
import { GatewayForm } from "./_gateway-form";

export const dynamic = "force-dynamic";

export default async function Page() {
  const { orgId, session } = await requireOrg();
  const canEdit = isAdminRole(await getMemberRole(db, session.user.id, orgId));
  const cfg = await getGatewayConfig(db, orgId);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold">IA / Modelos</h1>
        <p className="text-sm text-muted-foreground">
          Configura el proveedor, el modelo y tus API keys. Alimenta el agente, los Flows con IA y la base de conocimiento.
        </p>
      </div>
      {!canEdit && (
        <div role="note" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          Solo el dueño o un administrador puede cambiar esto. Puedes ver la configuración, pero no modificarla.
        </div>
      )}
      <fieldset disabled={!canEdit} className="min-w-0 border-0 p-0">
        <GatewayForm
          chatProvider={cfg?.chatProvider ?? "openai"}
          chatModel={cfg?.chatModel ?? "gpt-5-mini"}
          hasKey={{
            openai: !!cfg?.openaiKey,
            anthropic: !!cfg?.anthropicKey,
            google: !!cfg?.googleKey,
            openrouter: !!cfg?.openrouterKey,
            custom: !!cfg?.customKey,
          }}
          customBaseUrl={cfg?.customBaseUrl ?? ""}
          fallbackModel={cfg?.fallbackModel ?? ""}
          fallbackProvider={cfg?.fallbackProvider ?? ""}
        />
      </fieldset>
    </div>
  );
}
