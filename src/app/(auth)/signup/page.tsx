import { redirect } from "next/navigation";
import { db } from "@/lib/db/client";
import { env } from "@/lib/env";
import { nextOrPanel, safeNext } from "@/lib/auth/next-url";
import { resolveOrgForUser } from "@/lib/auth/resolve-org";
import { getSession } from "@/lib/auth/session";
import { SignupForm } from "./signup-form";

export const metadata = { title: "Crear cuenta · Lula" };

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const next = safeNext(typeof sp.next === "string" ? sp.next : null);

  const session = await getSession();
  if (session) {
    const orgId = await resolveOrgForUser(db, session.user.id, session.session.activeOrganizationId);
    if (orgId) redirect(nextOrPanel(next));
  }

  return <SignupForm next={next} signupDisabled={env.DISABLE_SIGNUP} />;
}
