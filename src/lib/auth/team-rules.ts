/**
 * Reglas de equipo SOLO para la interfaz (qué botones mostrar en Configuración › Equipo).
 * La seguridad real la pone Better Auth: removeMember y updateMemberRole validan el rol de
 * quien actúa en el servidor. Si se cambia `roles`/`ac` del plugin de organización, revisar
 * que ambos lados sigan diciendo lo mismo.
 */
import { isAdminRole } from "./session-roles";

export type TeamRole = "owner" | "admin" | "member";

const LABELS: Record<TeamRole, string> = {
  owner: "Propietario",
  admin: "Administrador",
  member: "Miembro",
};

/** Etiqueta en español del rol (acepta el texto crudo de Better Auth, p. ej. "admin,member"). */
export function roleLabel(role: string | null | undefined): string {
  const parts = (role ?? "member").split(",").map((r) => r.trim());
  const main: TeamRole = parts.includes("owner") ? "owner" : parts.includes("admin") ? "admin" : "member";
  return LABELS[main];
}

function mainRole(role: string | null | undefined): TeamRole {
  const parts = (role ?? "member").split(",").map((r) => r.trim());
  return parts.includes("owner") ? "owner" : parts.includes("admin") ? "admin" : "member";
}

type Ctx = {
  actorRole: string | null | undefined;
  actorUserId: string;
  target: { userId: string; role: string | null | undefined };
  ownerCount: number;
};

/** Nadie se quita a sí mismo, solo un propietario toca a otro propietario y nunca se deja la org sin propietario. */
export function canRemoveMember(c: Ctx): boolean {
  if (!isAdminRole(c.actorRole)) return false;
  if (c.target.userId === c.actorUserId) return false;
  const t = mainRole(c.target.role);
  if (t === "owner") return mainRole(c.actorRole) === "owner" && c.ownerCount > 1;
  return true;
}

export function canChangeRole(c: Ctx): boolean {
  if (!isAdminRole(c.actorRole)) return false;
  if (c.target.userId === c.actorUserId) return false;
  const t = mainRole(c.target.role);
  if (t === "owner") return mainRole(c.actorRole) === "owner" && c.ownerCount > 1;
  return true;
}

/** Roles que el actor puede asignar: un administrador no crea propietarios. */
export function assignableRoles(actorRole: string | null | undefined): TeamRole[] {
  return mainRole(actorRole) === "owner" ? ["owner", "admin", "member"] : ["admin", "member"];
}
