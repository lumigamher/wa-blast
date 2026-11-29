"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { MailPlusIcon, UserMinusIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { authClient } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { assignableRoles, canChangeRole, canRemoveMember, roleLabel, type TeamRole } from "@/lib/auth/team-rules";

export function InviteForm() {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function submit() {
    const target = email.trim().toLowerCase();
    if (!target.includes("@")) return toast.error("Escribe un correo válido");
    startTransition(async () => {
      const { error } = await authClient.organization.inviteMember({ email: target, role });
      if (error) {
        toast.error("No pude enviar la invitación. Revisa el correo e intenta de nuevo.");
        return;
      }
      toast.success(`Invitación enviada a ${target}`);
      setEmail("");
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-end gap-2 rounded-md border bg-background p-4">
      <div className="min-w-56 flex-1 space-y-1">
        <Label htmlFor="invite-email" className="text-xs">
          Correo
        </Label>
        <Input
          id="invite-email"
          type="email"
          placeholder="colega@tuempresa.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="invite-role" className="text-xs">
          Rol
        </Label>
        <select
          id="invite-role"
          value={role}
          onChange={(e) => setRole(e.target.value as "member" | "admin")}
          className="h-9 rounded-md border border-input bg-background px-3 text-sm"
        >
          <option value="member">Miembro</option>
          <option value="admin">Administrador</option>
        </select>
      </div>
      <Button onClick={submit} disabled={pending} size="sm" className="h-9">
        <MailPlusIcon className="size-4" />
        {pending ? "Enviando…" : "Invitar"}
      </Button>
    </div>
  );
}

export function InvitationRow({
  id,
  email,
  role,
  expiresAt,
  canManage,
}: {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  canManage: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function cancel() {
    startTransition(async () => {
      const { error } = await authClient.organization.cancelInvitation({ invitationId: id });
      if (error) {
        toast.error("No pude cancelar la invitación. Intenta de nuevo.");
        return;
      }
      toast.success("Invitación cancelada");
      router.refresh();
    });
  }

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{email}</div>
        <div className="text-xs text-muted-foreground">
          Expira {new Date(expiresAt).toLocaleDateString("es-CO", { dateStyle: "medium" })}
        </div>
      </div>
      <Badge variant="outline">{roleLabel(role)}</Badge>
      {canManage && (
        <Button variant="ghost" size="sm" disabled={pending} onClick={cancel} aria-label={`Cancelar invitación a ${email}`}>
          <XIcon className="size-3.5 text-muted-foreground" />
        </Button>
      )}
    </li>
  );
}

export function MemberRow({
  orgId,
  memberId,
  userId,
  name,
  email,
  role,
  actorRole,
  actorUserId,
  ownerCount,
}: {
  orgId: string;
  memberId: string;
  userId: string;
  name: string | null;
  email: string;
  role: string;
  actorRole: string;
  actorUserId: string;
  ownerCount: number;
}) {
  const [pending, startTransition] = useTransition();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [newRole, setNewRole] = useState<TeamRole | "">("");
  const router = useRouter();

  const ctx = { actorRole, actorUserId, target: { userId, role }, ownerCount };
  const removable = canRemoveMember(ctx);
  const roleEditable = canChangeRole(ctx);
  const options = assignableRoles(actorRole);
  const current = (["owner", "admin", "member"] as const).find((r) => role.split(",").map((x) => x.trim()).includes(r)) ?? "member";
  const label = name ?? email;

  function remove() {
    startTransition(async () => {
      const { error } = await authClient.organization.removeMember({ memberIdOrEmail: memberId, organizationId: orgId });
      if (error) {
        toast.error("No pude quitar a este miembro. Intenta de nuevo.");
        return;
      }
      toast.success(`${label} ya no hace parte del equipo`);
      setConfirmRemove(false);
      router.refresh();
    });
  }

  function applyRole() {
    if (!newRole) return;
    startTransition(async () => {
      const { error } = await authClient.organization.updateMemberRole({ memberId, role: newRole, organizationId: orgId });
      if (error) {
        toast.error("No pude cambiar el rol. Intenta de nuevo.");
        return;
      }
      toast.success(`Ahora ${label} es ${roleLabel(newRole).toLowerCase()}`);
      setNewRole("");
      router.refresh();
    });
  }

  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="flex size-8 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
        {label.trim().charAt(0).toUpperCase()}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{label}</div>
        <div className="truncate text-xs text-muted-foreground">{email}</div>
      </div>
      {roleEditable ? (
        <div className="flex items-center gap-1.5">
          <label htmlFor={`rol-${memberId}`} className="sr-only">
            Rol de {label}
          </label>
          <select
            id={`rol-${memberId}`}
            value={newRole || current}
            onChange={(e) => setNewRole(e.target.value === current ? "" : (e.target.value as TeamRole))}
            disabled={pending}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          >
            {options.map((r) => (
              <option key={r} value={r}>
                {roleLabel(r)}
              </option>
            ))}
          </select>
          {newRole && (
            <Button size="sm" className="h-8" disabled={pending} onClick={applyRole}>
              Cambiar rol
            </Button>
          )}
        </div>
      ) : (
        <Badge variant={current === "owner" ? "default" : "outline"}>{roleLabel(role)}</Badge>
      )}
      {removable && (
        <Button variant="ghost" size="sm" disabled={pending} onClick={() => setConfirmRemove(true)} aria-label={`Quitar a ${label} del equipo`}>
          <UserMinusIcon className="size-3.5 text-muted-foreground" />
          Quitar
        </Button>
      )}
      <Dialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Quitar a {label} del equipo?</DialogTitle>
            <DialogDescription>
              Perderá el acceso a esta cuenta de inmediato. Podrás invitarla de nuevo cuando quieras.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmRemove(false)} disabled={pending}>
              Cancelar
            </Button>
            <Button variant="destructive" onClick={remove} disabled={pending}>
              {pending ? "Quitando…" : "Quitar del equipo"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}
