// Utilidades de rol puras (sin imports de servidor) para poder usarlas en componentes cliente y tests.
export function isAdminRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return role
    .split(",")
    .map((r) => r.trim())
    .some((r) => r === "owner" || r === "admin");
}
