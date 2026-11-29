import { and, eq } from "drizzle-orm";
import { member } from "@/lib/db/schema";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth, type Session } from "./server";
import { db } from "@/lib/db/client";
import { resolveOrgForUser } from "./resolve-org";
import { isAdminRole } from "./session-roles";

// Cacheadas por request (React cache): layout, página y actions del mismo render
// comparten una sola lectura de sesión y de membresía.
export const getSession = cache(async (): Promise<Session | null> => {
  return auth.api.getSession({ headers: await headers() });
});

export async function requireSession(): Promise<Session> {
  const s = await getSession();
  if (!s) redirect("/login");
  return s;
}

export const requireOrg = cache(async (): Promise<{ session: Session; orgId: string }> => {
  const session = await requireSession();
  const orgId = await resolveOrgForUser(db, session.user.id, session.session.activeOrganizationId);
  if (!orgId) redirect("/login");

  return { session, orgId };
});

// ── Roles ────────────────────────────────────────────────────────────────────
// Better Auth guarda el rol del miembro como texto ("owner", "admin", "member";
// puede venir separado por comas si alguien tiene varios).

export const SIN_PERMISO =
  "Solo el dueño o un administrador de la cuenta puede hacer esto.";

export { isAdminRole };

export async function getMemberRole(
  database: typeof db,
  userId: string,
  orgId: string,
): Promise<string | null> {
  const [row] = await database
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, orgId)))
    .limit(1);
  return row?.role ?? null;
}

/**
 * Para server actions que cambian configuración, dinero o el equipo: exige
 * sesión, org activa y rol owner/admin. Devuelve un resultado en vez de lanzar,
 * para que la action responda `{ error }` con un mensaje claro.
 */
export async function requireOrgAdmin(): Promise<
  | { ok: true; session: Session; orgId: string; role: string }
  | { ok: false; error: string }
> {
  const { session, orgId } = await requireOrg();
  const role = await getMemberRole(db, session.user.id, orgId);
  if (!isAdminRole(role)) return { ok: false, error: SIN_PERMISO };
  return { ok: true, session, orgId, role: role as string };
}
