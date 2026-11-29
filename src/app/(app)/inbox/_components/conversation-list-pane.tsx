"use client";

import { displayIdentity } from "@/lib/inbox/display-identity";
import { useCallback, useEffect, useState, useTransition, useRef } from "react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useVirtualizer } from "@tanstack/react-virtual";
import { SearchIcon, Check, Bot, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FilterDialog } from "@/app/(app)/_components/filter-dialog";
import { getInboxData } from "@/app/(app)/inbox/actions";
import { ContactAvatar } from "@/app/(app)/inbox/_components/contact-avatar";
import { AgentBadge } from "@/app/(app)/inbox/_components/agent-badge";
import { LabelChips } from "@/app/(app)/inbox/_components/label-chips";

import { formatRelativeTime } from "@/lib/format/relative-time";
import { previewTexto } from "@/lib/inbox/preview";
import { mezclarPrimeraPagina } from "@/lib/inbox/paginacion";

interface VirtualizedConversationListProps {
  conversations: Awaited<ReturnType<typeof getInboxData>>["conversations"];
  data: Awaited<ReturnType<typeof getInboxData>>;
  activeConvId: string | null;
  searchParams: ReturnType<typeof useSearchParams>;
  parentRef: React.RefObject<HTMLDivElement | null>;
  hayMas: boolean;
  cargandoMas: boolean;
  onCargarMas: () => void;
}

function VirtualizedConversationList({
  conversations,
  data,
  activeConvId,
  searchParams,
  parentRef,
  hayMas,
  cargandoMas,
  onCargarMas,
}: VirtualizedConversationListProps) {
  const rowVirtualizer = useVirtualizer({
    count: conversations.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 80,
    overscan: 15,
    measureElement: typeof window !== 'undefined'
      ? (element) => element?.getBoundingClientRect().height
      : undefined,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();

  // Al acercarse al final de lo cargado, pide la página siguiente.
  const ultimoVisible = virtualItems[virtualItems.length - 1]?.index ?? -1;
  useEffect(() => {
    if (hayMas && !cargandoMas && ultimoVisible >= conversations.length - 10) onCargarMas();
  }, [ultimoVisible, conversations.length, hayMas, cargandoMas, onCargarMas]);

  return (
    <div ref={parentRef} className="flex-1 overflow-y-auto min-h-0">
      <div style={{ height: totalSize, position: "relative" }}>
        {virtualItems.map((virtualItem) => {
          const conv = conversations[virtualItem.index];
          const isActive = activeConvId === conv.id;

          return (
            <Link
              key={conv.id}
              href={`/inbox/${conv.id}${searchParams.toString() ? `?${searchParams.toString()}` : ""}`}
              scroll={false}
              ref={(el) => {
                if (el) {
                  rowVirtualizer.measureElement(el);
                }
              }}
              data-index={virtualItem.index}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${virtualItem.start}px)`,
              }}
              className={`block p-3 rounded-md hover:bg-muted/50 border border-transparent hover:border-border transition-colors group ${
                isActive ? "bg-accent border-primary" : ""
              }`}
            >
              <div className="flex items-start gap-2.5">
                <ContactAvatar
                  seed={conv.phone ?? conv.bsuid}
                  name={conv.contactName}
                  size={40}
                  className="mt-0.5"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2">
                    <div
                      className={`flex-1 truncate text-sm ${
                        conv.unreadCount > 0 ? "font-semibold" : "font-medium"
                      }`}
                    >
                      {displayIdentity({ name: conv.contactName, username: conv.username, phone: conv.phone, bsuid: conv.bsuid }, { formatPhone: true })}
                    </div>
                    {data.agentEnabled && (
                      <AgentBadge
                        agentEnabled={data.agentEnabled}
                        agentPaused={conv.agentPaused}
                      />
                    )}
                    <span
                      className={`shrink-0 text-[11px] tabular-nums ${
                        conv.unreadCount > 0
                          ? "font-medium text-emerald-600"
                          : "text-muted-foreground"
                      }`}
                    >
                      {formatRelativeTime(conv.lastMessageAt)}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2">
                    <div
                      className={`flex-1 truncate text-xs ${
                        conv.unreadCount > 0
                          ? "text-foreground"
                          : "text-muted-foreground"
                      }`}
                    >
                      {conv.previewDirection === "out" && (conv.preview || conv.previewType) && (
                        <span className="text-muted-foreground">Tú: </span>
                      )}
                      {previewTexto(conv.preview, conv.previewType)}
                    </div>
                    {conv.status === "resolved" && (
                      <div className="shrink-0" title="Resuelta">
                        <Check className="size-3 text-muted-foreground" />
                      </div>
                    )}
                    {conv.unreadCount > 0 && (
                      <div className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-emerald-600 text-[10px] font-bold text-white">
                        {conv.unreadCount}
                      </div>
                    )}
                  </div>
                  {conv.labels.length > 0 && (
                    <div className="mt-1">
                      <LabelChips labels={conv.labels} />
                    </div>
                  )}
                </div>
              </div>
            </Link>
          );
        })}
      </div>
      {cargandoMas && (
        <p className="py-3 text-center text-xs text-muted-foreground" role="status">
          Cargando más chats…
        </p>
      )}
    </div>
  );
}

export function ConversationListPane() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const parentRef = useRef<HTMLDivElement>(null);

  const [data, setData] = useState<Awaited<ReturnType<typeof getInboxData>> | null>(null);
  const [isPending, startTransition] = useTransition();
  const [isInitial, setIsInitial] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reintento, setReintento] = useState(0);
  const [cargandoMas, setCargandoMas] = useState(false);
  // Ya se bajó más de la primera página: el refresco mezcla en vez de reemplazar.
  const paginasExtra = useRef(false);
  const cargandoMasRef = useRef(false);

  // Extract current filter params
  const q = searchParams.get("q") ?? undefined;
  const unreadOnly = searchParams.get("unreadOnly") ?? undefined;
  const status = searchParams.get("status") ?? undefined;
  const agent = searchParams.get("agent") ?? undefined;
  const label = searchParams.get("label") ?? undefined;

  // Draft state for filter modal (estado vive fuera, en los tabs)
  const [draftAgent, setDraftAgent] = useState(agent || "all");
  const [draftUnreadOnly, setDraftUnreadOnly] = useState(unreadOnly === "true");
  const [draftLabel, setDraftLabel] = useState(label || "");

  // Reset draft when dialog opens
  const resetDraft = () => {
    setDraftAgent(agent || "all");
    setDraftUnreadOnly(unreadOnly === "true");
    setDraftLabel(label || "");
  };

  // Cambio de estado instantáneo desde los tabs (conserva el resto de filtros)
  const setStatusFilter = (value: "open" | "resolved" | "all") => {
    const params = new URLSearchParams(searchParams.toString());
    if (value === "open") params.delete("status");
    else params.set("status", value);
    router.replace(`/inbox${params.toString() ? `?${params.toString()}` : ""}`, { scroll: false });
  };

  // Extract current active conversation ID from pathname
  const activeConvId = pathname.startsWith("/inbox/")
    ? pathname.split("/")[2]
    : null;

  // Load data on mount and when filters change
  useEffect(() => {
    setLoadError(false);
    startTransition(async () => {
      try {
        const newData = await getInboxData({
          q,
          unreadOnly,
          status,
          agent,
          label,
        });
        paginasExtra.current = false;
        setData(newData);
      } catch {
        setLoadError(true);
      } finally {
        setIsInitial(false);
      }
    });
  }, [q, unreadOnly, status, agent, label, reintento]);

  const cursor = data?.nextCursor ?? null;
  const cargarMas = useCallback(() => {
    if (!cursor || cargandoMasRef.current) return;
    cargandoMasRef.current = true;
    setCargandoMas(true);
    getInboxData({ q, unreadOnly, status, agent, label, cursor })
      .then((pagina) => {
        paginasExtra.current = true;
        setData((prev) => {
          if (!prev) return pagina;
          const ya = new Set(prev.conversations.map((c) => c.id));
          return {
            ...prev,
            conversations: [...prev.conversations, ...pagina.conversations.filter((c) => !ya.has(c.id))],
            nextCursor: pagina.nextCursor,
          };
        });
      })
      .catch(() => {})
      .finally(() => {
        cargandoMasRef.current = false;
        setCargandoMas(false);
      });
  }, [cursor, q, unreadOnly, status, agent, label]);

  // Refresco silencioso de la primera página (los errores se ignoran: queda lo que había).
  const refrescar = useCallback(() => {
    startTransition(async () => {
      try {
        const newData = await getInboxData({ q, unreadOnly, status, agent, label });
        // Solo se vuelve a pedir la primera página; lo bajado con "cargar
        // más" se conserva debajo, junto con su cursor.
        setData((prev) =>
          prev && paginasExtra.current
            ? {
                ...newData,
                conversations: mezclarPrimeraPagina(prev.conversations, newData.conversations),
                nextCursor: prev.nextCursor,
              }
            : newData,
        );
        setLoadError(false);
      } catch {
        /* se reintenta en el siguiente ciclo */
      }
    });
  }, [q, unreadOnly, status, agent, label]);

  // Polling effect: refresh list every 15 seconds when document is visible and online
  useEffect(() => {
    const interval = setInterval(() => {
      if (!document.hidden && navigator.onLine && !isPending && !isInitial) refrescar();
    }, 15000);
    return () => clearInterval(interval);
  }, [refrescar, isPending, isInitial]);

  // El hilo avisa tras marcar leído para que el contador baje enseguida.
  useEffect(() => {
    const onRefresh = () => {
      if (!isInitial) refrescar();
    };
    window.addEventListener("lula:inbox-refresh", onRefresh);
    return () => window.removeEventListener("lula:inbox-refresh", onRefresh);
  }, [refrescar, isInitial]);

  if (loadError) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center" role="alert">
        <p className="text-sm text-muted-foreground">No pudimos cargar tus conversaciones.</p>
        <Button size="sm" variant="outline" onClick={() => setReintento((n) => n + 1)}>
          Reintentar
        </Button>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
        <div className="h-10 bg-muted rounded animate-pulse" />
        <div className="space-y-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-16 bg-muted rounded animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const activeFilterCount = [
    data?.agentEnabled && agent ? 1 : 0,
    unreadOnly === "true" ? 1 : 0,
    label ? 1 : 0,
  ].reduce((a, b) => a + b, 0);

  // Apply filters to draft state and close dialog
  const applyFilters = () => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);

    // Status: lo controlan los tabs; se conserva tal cual está en la URL
    if (status && status !== "open") {
      params.set("status", status);
    }

    // Agent: only set if not "all"
    if (data?.agentEnabled && draftAgent && draftAgent !== "all") {
      params.set("agent", draftAgent);
    }

    // Unread
    if (draftUnreadOnly) {
      params.set("unreadOnly", "true");
    }

    // Label
    if (draftLabel) {
      params.set("label", draftLabel);
    }

    const newUrl = `/inbox${params.toString() ? `?${params.toString()}` : ""}`;
    router.replace(newUrl, { scroll: false });
  };

  const clearFilters = () => {
    setDraftAgent("all");
    setDraftUnreadOnly(false);
    setDraftLabel("");
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (status && status !== "open") params.set("status", status);
    router.replace(`/inbox${params.toString() ? `?${params.toString()}` : ""}`, { scroll: false });
  };

  const hayFiltros = activeFilterCount > 0;
  const estado = status ?? "open";
  const textoVacio = q
    ? `Sin resultados para “${q}”${estado === "open" ? " en Abiertas" : ""}.`
    : hayFiltros
      ? "Ninguna conversación coincide con los filtros."
      : estado === "resolved"
        ? "Aún no tienes conversaciones resueltas."
        : estado === "open"
          ? "No tienes conversaciones abiertas."
          : "Tu inbox está vacío.";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
      {/* Search */}
      <form className="relative" onSubmit={(e) => {
        e.preventDefault();
        const formData = new FormData(e.currentTarget);
        const newQ = (formData.get("q") as string) || undefined;
        const params = new URLSearchParams();
        if (newQ) params.set("q", newQ);
        if (status) params.set("status", status);
        if (agent) params.set("agent", agent);
        if (unreadOnly) params.set("unreadOnly", unreadOnly);
        if (label) params.set("label", label);
        router.replace(`/inbox${params.toString() ? `?${params.toString()}` : ""}`, { scroll: false });
      }}>
        <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          name="q"
          defaultValue={q ?? ""}
          placeholder="Buscar…"
          aria-label="Buscar conversaciones"
          className="pl-8"
        />
      </form>

      {/* Estado (tabs, aplican al instante) + Filtros */}
      <div className="flex items-center gap-2">
        <div className="flex flex-1 rounded-lg border bg-muted/40 p-0.5">
          {(
            [
              ["open", "Abiertas"],
              ["resolved", "Resueltas"],
              ["all", "Todas"],
            ] as const
          ).map(([value, text]) => {
            const current = status ?? "open";
            const active = current === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(value)}
                className={`flex-1 rounded-md py-1.5 text-xs transition-colors ${
                  active
                    ? "bg-background font-medium shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {text}
              </button>
            );
          })}
        </div>
        <FilterDialog
          compact
          activeCount={activeFilterCount}
          onOpen={resetDraft}
          onApply={applyFilters}
          onClear={clearFilters}
        >
          {/* Agent */}
          {data?.agentEnabled && (
            <div className="space-y-2">
              <label className="text-sm font-medium">Agente</label>
              <div className="grid grid-cols-3 gap-2">
                {["all", "ia", "humano"].map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={draftAgent === value}
                    onClick={() => setDraftAgent(value)}
                    className={`text-xs py-2 px-3 rounded border transition-colors flex items-center justify-center gap-1 ${
                      draftAgent === value
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border hover:bg-muted"
                    }`}
                  >
                    {value === "ia" && <Bot className="size-3" />}
                    {value === "humano" && <User className="size-3" />}
                    {value === "all"
                      ? "Todos"
                      : value === "ia"
                        ? "IA"
                        : "Humano"}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Unread Toggle */}
          <div className="space-y-2">
            <label className="text-sm font-medium">Lectura</label>
            <button
              type="button"
              aria-pressed={draftUnreadOnly}
              onClick={() => setDraftUnreadOnly(!draftUnreadOnly)}
              className={`w-full text-xs py-2 px-3 rounded border transition-colors ${
                draftUnreadOnly
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border hover:bg-muted"
              }`}
            >
              Solo sin leer
            </button>
          </div>

          {/* Labels */}
          {data?.allLabels && data.allLabels.length > 0 && (
            <div className="space-y-2">
              <label className="text-sm font-medium">Etiqueta</label>
              <Select value={draftLabel} onValueChange={(value) => setDraftLabel(value || "")}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Selecciona una etiqueta" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">Todas</SelectItem>
                  {data.allLabels.map((lbl) => (
                    <SelectItem key={lbl.id} value={lbl.id}>
                      <span
                        className="inline-block w-3 h-3 rounded-full mr-2"
                        style={{ backgroundColor: lbl.color }}
                      />
                      {lbl.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </FilterDialog>
      </div>

      {/* Conversations List */}
      {data.conversations.length === 0 ? (
        <div className="flex-1 overflow-y-auto min-h-0">
          <Card className="p-3">
            <p className="text-xs text-muted-foreground text-center">{textoVacio}</p>
            {q && (status ?? "open") === "open" && (
              <div className="mt-2 flex justify-center">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => setStatusFilter("all")}
                >
                  Buscar en todas
                </Button>
              </div>
            )}
          </Card>
        </div>
      ) : (
        <VirtualizedConversationList
          conversations={data.conversations}
          data={data}
          activeConvId={activeConvId}
          searchParams={searchParams}
          parentRef={parentRef}
          hayMas={!!data.nextCursor}
          cargandoMas={cargandoMas}
          onCargarMas={cargarMas}
        />
      )}
    </div>
  );
}
