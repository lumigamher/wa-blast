"use client";

import { use, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckIcon, UsersIcon } from "lucide-react";
import { authClient, useSession } from "@/lib/auth/client";
import { loginHref } from "@/lib/auth/next-url";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function AceptarInvitacionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data: session, isPending: loadingSession } = useSession();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  function accept() {
    startTransition(async () => {
      const { data, error } = await authClient.organization.acceptInvitation({ invitationId: id });
      // Ya era miembro: el servidor marcó la invitación aceptada; se sigue como éxito.
      if (error?.code === "ALREADY_MEMBER") {
        const orgId = (error as { organizationId?: string }).organizationId;
        if (orgId) await authClient.organization.setActive({ organizationId: orgId });
        router.push("/panel");
        return;
      }
      if (error) {
        setError("No pude aceptar la invitación. Revisa que sea para este correo y que no haya vencido.");
        return;
      }
      // Activa la org recién aceptada para que el panel cargue sus datos.
      if (data?.invitation.organizationId) {
        await authClient.organization.setActive({ organizationId: data.invitation.organizationId });
      }
      router.push("/panel");
    });
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-muted/30 p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <UsersIcon className="size-5" /> Invitación a un equipo
          </CardTitle>
          <CardDescription>
            Te invitaron a colaborar en una organización de Lula.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loadingSession ? (
            <p className="text-sm text-muted-foreground">Cargando…</p>
          ) : session ? (
            <>
              <p className="text-sm">
                Sesión iniciada como <b>{session.user.email}</b>. La invitación debe ser para este
                mismo correo.
              </p>
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <Button onClick={accept} disabled={pending} className="w-full">
                <CheckIcon className="size-4" />
                {pending ? "Uniéndote…" : "Aceptar invitación"}
              </Button>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                Necesitas una cuenta con el correo invitado. Inicia sesión o crea tu cuenta y volverás
                a esta invitación.
              </p>
              <div className="flex gap-2">
                <Link href={loginHref(`/aceptar-invitacion/${id}`)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Iniciar sesión
                </Link>
                <Link href={`/signup?next=${encodeURIComponent(`/aceptar-invitacion/${id}`)}`} className={buttonVariants({ size: "sm" })}>
                  Crear cuenta
                </Link>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
