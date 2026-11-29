import { and, eq, gt, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { DB } from "@/lib/db/client";
import { invitation, member, organization, organizationSettings } from "@/lib/db/schema";

function slugify(email: string): string {
  const base = email
    .split("@")[0]
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  return base || "org";
}

export async function createOrgForNewUser(
  db: DB,
  user: { id: string; email: string; name?: string | null },
): Promise<void> {
  const already = await db.select().from(member).where(eq(member.userId, user.id));
  if (already.length > 0) return;

  const base = slugify(user.email);
  let slug = base;
  for (let i = 2; ; i++) {
    const clash = await db.select().from(organization).where(eq(organization.slug, slug));
    if (clash.length === 0) break;
    slug = `${base}-${i}`;
  }

  const orgId = randomUUID();
  const now = new Date();
  await db.insert(organization).values({ id: orgId, name: user.name || base, slug, createdAt: now });
  await db.insert(organizationSettings).values({ orgId, updatedAt: now });
  await db.insert(member).values({
    id: randomUUID(),
    organizationId: orgId,
    userId: user.id,
    role: "owner",
    createdAt: now,
  });
}

/** Código de error que la página de aceptar invitación trata como éxito. */
export const ALREADY_MEMBER = "ALREADY_MEMBER";

/**
 * Antes de aceptar una invitación: si el usuario ya es miembro de la org,
 * better-auth chocaría con el índice único member(user_id, organization_id) y
 * respondería 500. En ese caso la invitación se marca aceptada aquí y se
 * devuelve true para cortar el flujo sin insertar otro miembro.
 */
export async function settleInvitationIfAlreadyMember(
  db: DB,
  input: { invitationId: string; organizationId: string; userId: string },
): Promise<boolean> {
  const existing = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, input.organizationId), eq(member.userId, input.userId)))
    .limit(1);
  if (existing.length === 0) return false;
  await db
    .update(invitation)
    .set({ status: "accepted" })
    .where(and(eq(invitation.id, input.invitationId), eq(invitation.organizationId, input.organizationId)));
  return true;
}

/** Código con el que se corta un registro cuando DISABLE_SIGNUP está activo. */
export const SIGNUP_DISABLED = "SIGNUP_DISABLED";

/**
 * Con DISABLE_SIGNUP activo el registro público se cierra, pero un invitado (con una
 * invitación pendiente y vigente a su correo) sí puede crear su cuenta para aceptarla.
 * Better Auth solo ofrece `disableSignUp` global, que bloquearía también a los invitados.
 */
export async function isSignupAllowed(db: DB, email: string, signupDisabled: boolean): Promise<boolean> {
  if (!signupDisabled) return true;
  const rows = await db
    .select({ id: invitation.id })
    .from(invitation)
    .where(
      and(
        sql`lower(${invitation.email}) = ${email.trim().toLowerCase()}`,
        eq(invitation.status, "pending"),
        gt(invitation.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
