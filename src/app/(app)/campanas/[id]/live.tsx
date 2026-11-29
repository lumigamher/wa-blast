"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon, CopyIcon, DownloadIcon, OctagonXIcon, RotateCcwIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import {
  campaignStatusLabel,
  RECIPIENT_STATUS_LABELS,
  recipientErrorText,
} from "@/lib/campaigns/status-labels";
import { formatBogota } from "@/lib/campaigns/time";
import { cancelCampaignAction, retryFailedAction } from "./actions";

type Campaign = {
  id: string;
  name: string;
  templateName: string;
  templateLanguage: string;
  status: string;
  total: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  replied: number;
  scheduledAt: string | null;
  statusReason?: string | null;
  /** Filas que se pueden reintentar sin riesgo (fallidas claras + sin enviar). */
  retryable?: number;
  /** Fallos dudosos (interrumpidos / timeout): pudieron salir. */
  doubtful?: number;
  skipped?: number;
};

type Recipient = {
  id: number;
  phone: string | null;
  name: string | null;
  status: string;
  error: string | null;
};

export function Live({ campaignId, initial }: { campaignId: string; initial: Campaign }) {
  const [data, setData] = useState(initial);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [retrying, startRetry] = useTransition();
  const [stopping, startStop] = useTransition();
  const [retryLocked, setRetryLocked] = useState(false);
  const [confirmRetry, setConfirmRetry] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [includeDoubtful, setIncludeDoubtful] = useState(false);
  const [offline, setOffline] = useState(false);
  const router = useRouter();

  const isTerminal = data.status === "done" || data.status === "failed" || data.status === "cancelled";
  const inProgress = data.status === "queued" || data.status === "sending";

  useEffect(() => {
    let active = true;
    const tick = async () => {
      try {
        const [s, r] = await Promise.all([
          fetch(`/api/campaigns/${campaignId}/status`).then((r) => (r.ok ? r.json() : null)),
          fetch(`/api/campaigns/${campaignId}/recipients`).then((r) => (r.ok ? r.json() : null)),
        ]);
        if (!active) return;
        setOffline(false);
        if (s) setData(s);
        if (r) setRecipients(r);
      } catch {
        if (active) setOffline(true);
      }
    };
    tick();
    // En estado terminal se consulta una vez más (arriba) y se deja de sondear.
    if (isTerminal) {
      return () => {
        active = false;
      };
    }
    const id = setInterval(tick, 2500);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [campaignId, isTerminal]);

  // Un fallo asíncrono (webhook) después de "sent" puede hacer sent + failed > total.
  const done = Math.min(data.sent + data.failed, data.total);
  const pct = data.total > 0 ? Math.min(100, (done / data.total) * 100) : 0;
  const overflow = data.sent + data.failed > data.total;
  const unsent = Math.max(0, data.total - data.sent - data.failed);

  function doRetry() {
    setRetryLocked(true);
    startRetry(async () => {
      const res = await retryFailedAction(campaignId, { includeDoubtful });
      if (!res.ok) {
        setRetryLocked(false);
        toast.error(res.error);
        return;
      }
      toast.success(`Reintentando ${res.total} destinatarios en una campaña nueva.`);
      router.push(`/campanas/${res.campaignId}`);
    });
  }

  function doStop() {
    startStop(async () => {
      const res = await cancelCampaignAction(campaignId);
      setConfirmStop(false);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success("Envío detenido");
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <Link href="/campanas" className="text-xs text-muted-foreground hover:underline">
          <ArrowLeftIcon className="inline size-3" /> Campañas
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{data.name}</h1>
          <Badge
            variant={
              data.status === "done"
                ? "default"
                : data.status === "failed"
                  ? "destructive"
                  : data.status === "sending"
                    ? "secondary"
                    : "outline"
            }
          >
            {campaignStatusLabel(data.status)}
          </Badge>
          <Badge variant="outline" className="font-mono text-xs">
            {data.templateName} · {data.templateLanguage}
          </Badge>
        </div>
        {data.scheduledAt && (
          <p className="text-xs text-amber-700">Programada para {formatBogota(data.scheduledAt)}</p>
        )}
        {data.statusReason && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            {data.statusReason}
          </p>
        )}
        {inProgress && (
          <Button variant="outline" size="sm" onClick={() => setConfirmStop(true)} disabled={stopping}>
            <OctagonXIcon className="size-3.5" /> Detener envío
          </Button>
        )}
      </header>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Progreso</CardTitle>
          <CardDescription className="text-xs">
            {done} de {data.total} procesados
            {isTerminal && unsent > 0 ? ` · ${unsent} sin enviar` : ""}
            {offline ? " · Reconectando…" : ""}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Progress value={pct} aria-label={`Progreso del envío: ${done} de ${data.total}`} />
          {overflow && (
            <p className="mt-2 text-xs text-muted-foreground">
              Algunos mensajes figuran como enviados y luego fallaron; por eso los números de abajo pueden sumar más que el total.
            </p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Total" value={data.total} />
        <Stat label="Enviados" value={data.sent} color="text-emerald-600" />
        <Stat label="Entregados" value={data.delivered} color="text-blue-600" />
        <Stat label="Leídos" value={data.read} color="text-indigo-600" />
        <Stat label="Fallidos" value={data.failed} color="text-red-600" />
        <Stat label="Respondieron" value={data.replied} color="text-amber-600" />
      </div>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle className="text-sm">Destinatarios</CardTitle>
            <CardDescription className="text-xs">
              {isTerminal ? "Detalle final." : offline ? "Reconectando…" : "Actualiza automáticamente."}
            </CardDescription>
          </div>
          <div className="flex gap-2">
            <Link
              href={`/campanas/nueva?template=${encodeURIComponent(`${data.templateName}|${data.templateLanguage}`)}`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <CopyIcon className="size-3.5" /> Duplicar
            </Link>
            <a
              href={`/api/campaigns/${campaignId}/export`}
              download
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <DownloadIcon className="size-3.5" /> Exportar CSV
            </a>
            {isTerminal && (data.retryable ?? 0) + (data.doubtful ?? 0) > 0 && (
              <Button
                variant="outline"
                size="sm"
                disabled={retrying || retryLocked}
                onClick={() => setConfirmRetry(true)}
              >
                <RotateCcwIcon className="size-3.5" />
                {retrying ? "Creando…" : `Reintentar (${data.retryable ?? 0})`}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-hidden rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-left">
                  <th className="px-3 py-2">Nombre</th>
                  <th className="px-3 py-2">Teléfono</th>
                  <th className="px-3 py-2">Estado</th>
                  <th className="px-3 py-2">Error</th>
                </tr>
              </thead>
              <tbody>
                {recipients.slice(0, 200).map((r) => (
                  <tr key={r.id} className="border-t">
                    <td className="px-3 py-2">{r.name ?? "—"}</td>
                    <td className="px-3 py-2 font-mono text-xs">{r.phone}</td>
                    <td className="px-3 py-2">
                      <RecipientBadge s={r.status} />
                    </td>
                    <td className="px-3 py-2 max-w-sm truncate text-xs text-red-600" title={r.error ?? ""}>{recipientErrorText(r.error)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {recipients.length > 200 && (
            <p className="mt-2 text-xs text-muted-foreground">Mostrando los primeros 200.</p>
          )}
        </CardContent>
      </Card>

      <Dialog open={confirmStop} onOpenChange={setConfirmStop}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Detener el envío?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Los mensajes que ya salieron no se pueden recoger. Los que faltan no se enviarán.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmStop(false)}>
              Seguir enviando
            </Button>
            <Button variant="destructive" disabled={stopping} onClick={doStop}>
              {stopping ? "Deteniendo…" : "Detener envío"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmRetry} onOpenChange={setConfirmRetry}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Reintentar los que fallaron?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Se creará una campaña nueva con {data.retryable ?? 0} destinatarios (los que fallaron con un error claro o no
            llegaron a enviarse).
          </p>
          {(data.doubtful ?? 0) > 0 && (
            <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={includeDoubtful}
                onChange={(e) => setIncludeDoubtful(e.target.checked)}
              />
              <span>
                {data.doubtful} dudosas, revísalas antes: el envío se interrumpió y es posible que el mensaje sí haya
                salido. Si las incluyes, esas personas podrían recibirlo dos veces.
              </span>
            </label>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmRetry(false)}>
              Volver
            </Button>
            <Button
              disabled={retrying || retryLocked || ((data.retryable ?? 0) === 0 && !includeDoubtful)}
              onClick={() => {
                setConfirmRetry(false);
                doRetry();
              }}
            >
              Reintentar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({ label, value, color }: { label: string; value: number; color?: string }) {
  return (
    <div className="rounded-md border bg-background p-3">
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`text-xl font-semibold tabular-nums ${color ?? ""}`}>{value}</div>
    </div>
  );
}

function RecipientBadge({ s }: { s: string }) {
  const variant: "default" | "secondary" | "destructive" | "outline" =
    s === "sent" || s === "delivered" || s === "read"
      ? "default"
      : s === "failed"
        ? "destructive"
        : s === "replied"
          ? "secondary"
          : "outline";
  return (
    <Badge variant={variant} className="text-[11px]">
      {RECIPIENT_STATUS_LABELS[s] ?? s}
    </Badge>
  );
}
