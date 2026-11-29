import { redirect } from "next/navigation";
import { db } from "@/lib/db/client";
import { env } from "@/lib/env";
import { nextOrPanel, safeNext } from "@/lib/auth/next-url";
import { resolveOrgForUser } from "@/lib/auth/resolve-org";
import { getSession } from "@/lib/auth/session";
import { LoginForm } from "./login-form";

export const metadata = { title: "Iniciar sesión · Lula" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const next = safeNext(typeof sp.next === "string" ? sp.next : null);

  // Con sesión (y una org a la que entrar) no tiene sentido ver el login. Si la
  // sesión no tiene org se deja pasar para no hacer un bucle con requireOrg.
  const session = await getSession();
  if (session) {
    const orgId = await resolveOrgForUser(db, session.user.id, session.session.activeOrganizationId);
    if (orgId) redirect(nextOrPanel(next));
  }

  return <LoginForm next={next} signupDisabled={env.DISABLE_SIGNUP} />;
}
