import Link from "next/link";
import { ArrowLeftIcon, CheckCircle2Icon, AlertCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { db } from "@/lib/db/client";
import { getMemberRole, isAdminRole, requireOrg } from "@/lib/auth/session";
import { userSafeMessage } from "@/lib/auth/safe-error";
import { getOrgSettings, ensureVerifyToken } from "@/lib/org/settings";
import { env } from "@/lib/env";
import { saveForwardUrlAction, saveMetaCredsAction, saveOptoutKeywordsAction } from "../actions";
import { ToastForm } from "@/components/toast-form";
import { getCatalogConfig } from "@/lib/agent/integrations/catalog/config";
import { credsFromSettings } from "@/lib/meta/graph";
import { estadoPlantillasTienda, type EstadoPlantilla } from "@/lib/tienda/plantillas";
import { PlantillasTienda } from "./_components/plantillas-tienda";
import { CopyField } from "./_components/copy-field";
import { TestConnection } from "./_components/test-connection";
import { RecibosWhatsapp } from "./_components/recibos-whatsapp";
import { getAgentConfig } from "@/lib/agent/config";

export const dynamic = "force-dynamic";

export default async function MetaSettingsPage() {
  const { orgId, session } = await requireOrg();
  const canEdit = isAdminRole(await getMemberRole(db, session.user.id, orgId));
  const s = await getOrgSettings(db, orgId);
  // El verify token solo se muestra (y se crea) para quien puede configurar.
  const verifyToken = canEdit ? await ensureVerifyToken(db, orgId) : null;
  // Los secretos descifrados NO salen del servidor: al cliente solo llega si existen.
  const hasToken = Boolean(s.metaAccessToken);
  const hasSecret = Boolean(s.metaAppSecret);
  const configured = Boolean(s.metaPhoneId && s.metaAccessToken && s.metaWabaId);
  const webhookUrl = `${env.PUBLIC_BASE_URL ?? env.BETTER_AUTH_URL}/api/webhook/meta`;
  const { readReceipts, typingIndicator } = await getAgentConfig(db, orgId);

  // Plantillas de la tienda: solo si el catálogo de la org es Medusa.
  const esTienda = (await getCatalogConfig(db, orgId))?.provider === "medusa";
  const creds = credsFromSettings(s);
  let estados: EstadoPlantilla[] = [];
  let errorEstados: string | null = null;
  if (esTienda && creds) {
    try {
      estados = await estadoPlantillasTienda(creds);
    } catch (e) {
      errorEstados = userSafeMessage(e, "No se pudo consultar a Meta", "estadoPlantillasTienda");
    }
  }

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <Link href="/configuracion" className="text-xs text-muted-foreground hover:underline">
          <ArrowLeftIcon className="inline size-3" /> Configuración
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Meta WhatsApp</h1>
          {configured ? (
            <Badge variant="outline" className="border-emerald-300 text-emerald-700">
              <CheckCircle2Icon className="mr-1 size-3" /> Configurado
            </Badge>
          ) : (
            <Badge variant="outline" className="border-amber-300 text-amber-700">
              <AlertCircleIcon className="mr-1 size-3" /> Sin configurar
            </Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          Estas credenciales se almacenan encriptadas (AES-256-GCM) y solo se descifran al llamar a la API de Meta.
        </p>
      </header>

      {!canEdit && (
        <div role="note" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          Solo el dueño o un administrador puede cambiar esto. Puedes ver la configuración, pero no modificarla.
        </div>
      )}

      <fieldset disabled={!canEdit} className="min-w-0 space-y-6 border-0 p-0">
      <Card className="border-2 border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-900/10">
        <CardHeader>
          <CardTitle className="text-base">Conecta tu WhatsApp</CardTitle>
          <CardDescription className="text-xs">
            Sigue estos pasos para apuntar los webhooks de Meta a tu instancia de Lula.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <CopyField label="Webhook URL" value={webhookUrl} />
          {verifyToken && <CopyField label="Verify token" value={verifyToken} />}

          <div className="rounded-lg bg-background p-3">
            <p className="mb-2 text-xs font-medium text-foreground">Pasos a seguir:</p>
            <ol className="space-y-2 text-xs text-muted-foreground">
              <li className="flex gap-2">
                <span className="font-semibold">1.</span>
                <span>
                  En Meta Business Manager → tu App → WhatsApp → Configuration, busca la sección{" "}
                  <code className="rounded bg-muted px-1 text-foreground">Webhooks</code>.
                </span>
              </li>
              <li className="flex gap-2">
                <span className="font-semibold">2.</span>
                <span>
                  En <code className="rounded bg-muted px-1 text-foreground">Edit Callback URL</code>, pega la URL de
                  arriba y el Verify token. Dale{" "}
                  <code className="rounded bg-muted px-1 text-foreground">Verify and Save</code>.
                </span>
              </li>
              <li className="flex gap-2">
                <span className="font-semibold">3.</span>
                <span>
                  Suscríbete a <strong>todos</strong> los campos del webhook — como mínimo{" "}
                  <code className="rounded bg-muted px-1 text-foreground">messages</code>,{" "}
                  <code className="rounded bg-muted px-1 text-foreground">message_template_status_update</code>,{" "}
                  <code className="rounded bg-muted px-1 text-foreground">message_template_quality_update</code>,{" "}
                  <code className="rounded bg-muted px-1 text-foreground">template_category_update</code>,{" "}
                  <code className="rounded bg-muted px-1 text-foreground">history</code> y{" "}
                  <code className="rounded bg-muted px-1 text-foreground">calls</code> (mensajes, plantillas, historial y llamadas).
                </span>
              </li>
            </ol>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Tus credenciales de Meta</CardTitle>
          <CardDescription className="text-xs">
            Encuéntralas en Meta Business Manager → WhatsApp → API Setup.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ToastForm action={saveMetaCredsAction} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Phone Number ID" name="metaPhoneId" defaultValue={s.metaPhoneId ?? ""} />
              <Field label="WABA ID" name="metaWabaId" defaultValue={s.metaWabaId ?? ""} />
              <Field
                label="App ID"
                name="metaAppId"
                defaultValue={s.metaAppId ?? ""}
                hint="Meta App ID para carga de medios"
              />
              <Field
                label="Access Token"
                name="metaAccessToken"
                type="password"
                defaultValue=""
                saved={hasToken}
                hint="System User Token recomendado (sin expiración)"
              />
              <Field
                label="App Secret"
                name="metaAppSecret"
                type="password"
                defaultValue=""
                saved={hasSecret}
                hint="Para verificar firmas de webhooks"
              />
            </div>
            <div className="flex justify-end">
              <Button type="submit">Guardar credenciales</Button>
            </div>
          </ToastForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Probar conexión</CardTitle>
          <CardDescription className="text-xs">
            Verifica que tus credenciales sean correctas y que tu número esté activo.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TestConnection />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Leído y «escribiendo…»</CardTitle>
          <CardDescription className="text-xs">
            Lo que ve el cliente en WhatsApp cuando el agente o el equipo leen y responden sus mensajes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <RecibosWhatsapp initial={{ readReceipts, typingIndicator }} />
        </CardContent>
      </Card>

      {esTienda && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Plantillas de la tienda</CardTitle>
            <CardDescription className="text-xs">
              Plantillas que la tienda necesita en la línea de WhatsApp conectada.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <PlantillasTienda estados={estados} sinCredenciales={!creds} errorConsulta={errorEstados} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">URL de reenvío (opcional)</CardTitle>
          <CardDescription className="text-xs">
            Si tienes otra app (Chatwoot, Wati, tu CRM), Lula le reenviará los webhooks de Meta byte-a-byte.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ToastForm action={saveForwardUrlAction} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="forwardUrl">URL externa</Label>
              <Input
                id="forwardUrl"
                name="forwardUrl"
                type="url"
                defaultValue={s.forwardUrl ?? ""}
                placeholder="https://your-crm.example.com/meta-webhook"
              />
            </div>
            <Button type="submit">Guardar</Button>
          </ToastForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Palabras de baja</CardTitle>
          <CardDescription className="text-xs">
            Cuando un contacto responda con cualquiera de estas palabras, se marcará como dada de baja automáticamente.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ToastForm action={saveOptoutKeywordsAction} className="space-y-3">
            <textarea
              name="keywords"
              rows={3}
              defaultValue={s.optoutKeywords.join(", ")}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm font-mono"
              placeholder="STOP, BAJA, UNSUBSCRIBE, CANCELAR"
            />
            <div className="flex justify-end">
              <Button type="submit">Guardar palabras</Button>
            </div>
          </ToastForm>
        </CardContent>
      </Card>
      </fieldset>
    </div>
  );
}

function Field({
  label,
  name,
  defaultValue,
  type = "text",
  hint,
  saved = false,
}: {
  label: string;
  name: string;
  defaultValue: string;
  type?: string;
  hint?: string;
  saved?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        type={type}
        defaultValue={defaultValue}
        autoComplete={saved || type === "password" ? "off" : undefined}
        placeholder={saved ? "•••••••• guardado; escribe uno nuevo para cambiarlo" : undefined}
      />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
