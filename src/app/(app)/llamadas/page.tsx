import { requireModuleAccess } from "@/lib/billing/require-module";
import {
  PhoneIncomingIcon,
  PhoneMissedIcon,
  PhoneOutgoingIcon,
  SearchIcon,
} from "lucide-react";
import Link from "next/link";
import { LocalDateTime } from "@/components/local-datetime";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { requireOrg } from "@/lib/auth/session";
import { countMissedCalls, listCalls } from "@/lib/calls/store";
import { db } from "@/lib/db/client";
import { ContactAvatar } from "@/app/(app)/inbox/_components/contact-avatar";
import { NuevaLlamada } from "./_nueva-llamada";
import { CALLS_TZ, callStatusLabel, dayLabel, filterHref, isMissedStatus } from "./_helpers";

export const dynamic = "force-dynamic";

export default async function LlamadasPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; direction?: string; q?: string }>;
}) {
  await requireModuleAccess("llamadas");
  const { status, direction, q } = await searchParams;
  const { orgId } = await requireOrg();

  const [calls, missedCount] = await Promise.all([
    listCalls(db, orgId, { status, direction, q, limit: 300 }),
    countMissedCalls(db, orgId),
  ]);

  const groups: { label: string; items: typeof calls }[] = [];
  for (const call of calls) {
    const label = dayLabel(new Date(call.createdAt));
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(call);
    else groups.push({ label, items: [call] });
  }

  function getStatusIcon(call: (typeof calls)[0]) {
    if (isMissedStatus(call.status))
      return (
        <PhoneMissedIcon className="size-4 text-red-600 dark:text-red-400" />
      );
    return call.direction === "out" ? (
      <PhoneOutgoingIcon className="size-4 text-muted-foreground" />
    ) : (
      <PhoneIncomingIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
    );
  }

  function getDurationLabel(durationSec: number | null) {
    if (!durationSec) return "—";
    const minutes = Math.floor(durationSec / 60);
    const seconds = durationSec % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  const cur = { status, direction, q };
  const answeredActive = status === "answered" || status === "completed";
  const filters = [
    { label: "Todas", href: filterHref(cur, { status: undefined, direction: undefined }), isActive: !status && !direction },
    { label: "Perdidas", href: filterHref(cur, { status: "missed" }), isActive: status === "missed" },
    { label: "Contestadas", href: filterHref(cur, { status: "answered" }), isActive: answeredActive },
    { label: "Entrantes", href: filterHref(cur, { direction: "in" }), isActive: direction === "in" },
    { label: "Salientes", href: filterHref(cur, { direction: "out" }), isActive: direction === "out" },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Llamadas</h1>
          <p className="text-sm text-muted-foreground">
            Registro de todas tus llamadas de WhatsApp
          </p>
        </div>
        <NuevaLlamada />
      </div>

      {/* Filters */}
      <div className="flex items-center gap-1 flex-wrap">
        {filters.map((filter) => (
          <Link
            key={filter.label}
            href={filter.href}
            className={`text-xs px-3 py-1 rounded-full border transition-colors ${
              filter.isActive
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border hover:bg-muted"
            }`}
          >
            {filter.label}
            {filter.label === "Perdidas" && missedCount > 0 && (
              <span
                aria-label={`${missedCount} llamadas perdidas en los últimos 7 días`}
                className="ml-1.5 inline-flex items-center justify-center rounded-full bg-red-600 px-1.5 text-[10px] font-semibold text-white"
              >
                {missedCount}
              </span>
            )}
          </Link>
        ))}
      </div>

      {/* Search */}
      <form className="relative max-w-xs" role="search">
        {status && <input type="hidden" name="status" value={status} />}
        {direction && <input type="hidden" name="direction" value={direction} />}
        <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          name="q"
          aria-label="Buscar llamadas por nombre o número"
          type="search"
          defaultValue={q ?? ""}
          placeholder="Buscar…"
          className="pl-8"
        />
      </form>

      {/* Calls List */}
      <div className="flex-1 overflow-y-auto">
        {calls.length === 0 ? (
          <Card className="p-8 flex items-center justify-center h-full">
            <div className="text-center">
              <p className="text-sm text-muted-foreground">
                {q
                  ? "Sin llamadas encontradas"
                  : status === "missed"
                    ? "Sin llamadas perdidas"
                    : answeredActive
                      ? "Sin llamadas contestadas"
                      : direction === "in"
                        ? "Sin llamadas entrantes"
                        : direction === "out"
                          ? "Sin llamadas salientes"
                          : "Sin llamadas todavía"}
              </p>
            </div>
          </Card>
        ) : (
          <div className="space-y-4">
            {groups.map((group) => (
              <div key={group.label} className="space-y-2">
                <div className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {group.label}
                </div>
                {group.items.map((call) => (
                  <div
                    key={call.id}
                    className="relative block p-3 rounded-md hover:bg-muted/50 border border-transparent hover:border-border transition-colors"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 flex-1 min-w-0">
                        <ContactAvatar
                          seed={call.phone}
                          name={call.contactName}
                          size={40}
                        />
                        <div className="flex-1 min-w-0">
                          {/* El enlace cubre toda la fila (after:inset-0); el audio queda por encima. */}
                          <Link
                            href={`/inbox/${call.conversationId}`}
                            className="text-sm font-medium after:absolute after:inset-0 after:content-['']"
                          >
                            {call.contactName || call.phone}
                          </Link>
                          <div className="text-xs text-muted-foreground">
                            {call.phone}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 flex-shrink-0">
                        <div className="flex items-center gap-1.5 text-xs">
                          {getStatusIcon(call)}
                          <span>{callStatusLabel(call)}</span>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {getDurationLabel(call.durationSec)}
                        </div>
                        {call.recordingMediaId && (
                          <audio
                            controls
                            preload="none"
                            aria-label={`Grabación de la llamada con ${call.contactName || call.phone}`}
                            src={`/media/${call.recordingMediaId}`}
                            className="relative z-10 h-8 max-w-[180px]"
                          />
                        )}
                        <LocalDateTime
                          iso={String(call.createdAt)}
                          opts={{ dateStyle: "medium", timeStyle: "short", timeZone: CALLS_TZ }}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
