"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { PencilIcon, Trash2Icon, XCircleIcon, CalendarClockIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { bogotaInputToIso, isFutureBogota, isoToBogotaInput } from "@/lib/campaigns/time";
import {
  cancelCampaignAction, deleteCampaignAction, rescheduleCampaignAction,
} from "./[id]/actions";

export function CampaignActions({
  id, status, scheduledAt,
}: { id: string; status: string; scheduledAt: number | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [openResched, setOpenResched] = useState(false);
  const [openDelete, setOpenDelete] = useState(false);
  const [openCancel, setOpenCancel] = useState(false);
  const [when, setWhen] = useState(isoToBogotaInput(scheduledAt));

  const isDraft = status === "draft";
  const inProgress = status === "queued" || status === "sending";
  const canDelete = ["draft", "cancelled", "done", "failed"].includes(status);

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, okMsg: string, close: () => void) {
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(okMsg);
        close();
        router.refresh();
      } else {
        toast.error(r.error ?? "Error");
      }
    });
  }

  return (
    <div className="flex items-center gap-1">
      {isDraft && (
        <Button variant="ghost" size="sm" title="Editar"
          onClick={() => router.push(`/campanas/nueva?from=${id}`)}>
          <PencilIcon className="size-4" />
        </Button>
      )}

      {isDraft && (
        <Dialog open={openResched} onOpenChange={setOpenResched}>
          <DialogTrigger render={<Button variant="ghost" size="sm" title="Reprogramar" />}>
            <CalendarClockIcon className="size-4" />
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Reprogramar campaña</DialogTitle></DialogHeader>
            <Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            <p className="text-xs text-muted-foreground">Hora de Colombia.</p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpenResched(false)}>Cancelar</Button>
              <Button disabled={pending || !when || !isFutureBogota(when)}
                onClick={() => run(
                  () => rescheduleCampaignAction(id, bogotaInputToIso(when) ?? ""),
                  "Campaña reprogramada", () => setOpenResched(false),
                )}>Guardar</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {isDraft && (
        <Dialog open={openCancel} onOpenChange={setOpenCancel}>
          <DialogTrigger render={<Button variant="ghost" size="sm" title="Cancelar envío" />}>
            <XCircleIcon className="size-4" />
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>¿Cancelar esta campaña?</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">No se enviará. Quedará registrada como cancelada.</p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpenCancel(false)}>Volver</Button>
              <Button disabled={pending}
                onClick={() => run(() => cancelCampaignAction(id), "Campaña cancelada", () => setOpenCancel(false))}>
                Cancelar campaña
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {inProgress && (
        <Dialog open={openCancel} onOpenChange={setOpenCancel}>
          <DialogTrigger render={<Button variant="ghost" size="sm" title="Detener envío" />}>
            <XCircleIcon className="size-4 text-destructive" />
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>¿Detener el envío?</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">
              Los mensajes que ya salieron no se pueden recoger. Los que faltan no se enviarán.
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpenCancel(false)}>Seguir enviando</Button>
              <Button variant="destructive" disabled={pending}
                onClick={() => run(() => cancelCampaignAction(id), "Envío detenido", () => setOpenCancel(false))}>
                Detener envío
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {canDelete && (
        <Dialog open={openDelete} onOpenChange={setOpenDelete}>
          <DialogTrigger render={<Button variant="ghost" size="sm" title="Eliminar" />}>
            <Trash2Icon className="size-4 text-destructive" />
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>¿Eliminar esta campaña?</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">Se borra de forma permanente, junto con sus destinatarios.</p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpenDelete(false)}>Volver</Button>
              <Button variant="destructive" disabled={pending}
                onClick={() => run(() => deleteCampaignAction(id), "Campaña eliminada", () => setOpenDelete(false))}>
                Eliminar
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
