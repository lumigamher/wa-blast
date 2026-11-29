import { describe, expect, it } from "vitest";
import { assignableRoles, canChangeRole, canRemoveMember, roleLabel } from "./team-rules";

const base = { actorUserId: "me", ownerCount: 1 };

describe("roleLabel", () => {
  it("traduce los roles", () => {
    expect(roleLabel("owner")).toBe("Propietario");
    expect(roleLabel("admin")).toBe("Administrador");
    expect(roleLabel("member")).toBe("Miembro");
    expect(roleLabel("admin,member")).toBe("Administrador");
    expect(roleLabel(null)).toBe("Miembro");
  });
});

describe("canRemoveMember / canChangeRole", () => {
  it("un miembro no puede nada", () => {
    expect(canRemoveMember({ ...base, actorRole: "member", target: { userId: "x", role: "member" } })).toBe(false);
    expect(canChangeRole({ ...base, actorRole: "member", target: { userId: "x", role: "member" } })).toBe(false);
  });
  it("nadie se quita ni se cambia el rol a sí mismo", () => {
    expect(canRemoveMember({ ...base, actorRole: "owner", target: { userId: "me", role: "owner" } })).toBe(false);
    expect(canChangeRole({ ...base, actorRole: "owner", target: { userId: "me", role: "owner" } })).toBe(false);
  });
  it("un administrador gestiona miembros pero no propietarios", () => {
    expect(canRemoveMember({ ...base, actorRole: "admin", target: { userId: "x", role: "member" } })).toBe(true);
    expect(canRemoveMember({ ...base, ownerCount: 2, actorRole: "admin", target: { userId: "x", role: "owner" } })).toBe(false);
  });
  it("no se deja la org sin propietario", () => {
    expect(canRemoveMember({ ...base, ownerCount: 1, actorRole: "owner", target: { userId: "x", role: "owner" } })).toBe(false);
    expect(canChangeRole({ ...base, ownerCount: 2, actorRole: "owner", target: { userId: "x", role: "owner" } })).toBe(true);
  });
  it("roles asignables", () => {
    expect(assignableRoles("owner")).toEqual(["owner", "admin", "member"]);
    expect(assignableRoles("admin")).toEqual(["admin", "member"]);
  });
});
