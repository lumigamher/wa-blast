import { redirect } from "next/navigation";
import { db } from "@/lib/db/client";
import { getMemberRole, isAdminRole, requireOrg, SIN_PERMISO } from "@/lib/auth/session";
import { getOnboardingStatus } from "@/lib/onboarding/status";
import { getOrgSettings } from "@/lib/org/settings";
import { Wizard } from "./_components/wizard";
import { ensureVerifyTokenAction } from "./actions";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

export default async function ConectarPage() {
  const { orgId, session } = await requireOrg();
  const canEdit = isAdminRole(await getMemberRole(db, session.user.id, orgId));
  const initialStatus = await getOnboardingStatus(db, orgId);
  if (initialStatus.complete) redirect("/panel");
  // El verify token solo lo ve (y se crea para) quien puede configurar.
  const webhook = canEdit
    ? await ensureVerifyTokenAction()
    : { url: `${env.PUBLIC_BASE_URL ?? env.BETTER_AUTH_URL}/api/webhook/meta`, token: "" };
  const settings = await getOrgSettings(db, orgId);

  // Booleanos de credenciales guardadas (valores no sensibles)
  const savedCreds = {
    phoneId: settings.metaPhoneId ?? "",
    wabaId: settings.metaWabaId ?? "",
    appId: settings.metaAppId ?? "",
    hasToken: Boolean(settings.metaAccessToken),
    hasSecret: Boolean(settings.metaAppSecret),
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6 py-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Conectar WhatsApp</h1>
        <p className="text-sm text-muted-foreground">
          Te guiamos paso a paso para activar tu número de WhatsApp Business.
        </p>
      </header>

      {!canEdit && (
        <div role="note" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          {SIN_PERMISO.replace("hacer esto", "cambiar esto")} Pídele a quien administra tu cuenta que complete la conexión.
        </div>
      )}
      <fieldset disabled={!canEdit} className="min-w-0 border-0 p-0">
        <Wizard initialStatus={initialStatus} webhook={webhook} savedCreds={savedCreds} />
      </fieldset>
    </div>
  );
}
