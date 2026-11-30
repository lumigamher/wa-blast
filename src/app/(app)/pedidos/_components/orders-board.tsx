"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  BanknoteIcon,
  CheckIcon,
  ChefHatIcon,
  CreditCardIcon,
  HistoryIcon,
  InboxIcon,
  MapPinIcon,
  PackageCheckIcon,
  TruckIcon,
} from "lucide-react";
import { toast } from "sonner";
import { formatRelativeTime, minutesSince } from "@/lib/format/relative-time";
import type { OrderListItem } from "@/lib/agent/catalog/orders";
import { cop } from "@/lib/tienda/mensajes";
import {
  getOrdersBoardData,
  setOrderDispatchedAction,
  updateOrderStatusAction,
  type BoardColumnKey,
  type OrdersBoardData,
} from "../actions";

const COLUMNS: {
  key: BoardColumnKey;
  title: string;
  icon: typeof InboxIcon;
  accent: string;
  dot: string;
}[] = [
  { key: "nuevos", title: "Nuevos", icon: InboxIcon, accent: "text-amber-600", dot: "bg-amber-500" },
  { key: "confirmados", title: "Confirmados", icon: ChefHatIcon, accent: "text-sky-600", dot: "bg-sky-500" },
  { key: "pagados", title: "Pagados", icon: CreditCardIcon, accent: "text-emerald-600", dot: "bg-emerald-500" },
  { key: "despachados", title: "Despachados", icon: TruckIcon, accent: "text-muted-foreground", dot: "bg-zinc-400" },
];

const formatCop = cop;

const POLL_MS = 20000;

/** Firma barata del tablero: si no cambió nada, no se reemplaza el estado (ni se re-renderiza). */
function firmaTablero(d: OrdersBoardData): string {
  const fila = (o: OrderListItem) =>
    `${o.id}:${o.status}:${o.dispatchedAt?.getTime() ?? ""}:${o.totalCop}:${o.paymentMethod ?? ""}:${o.medusaOrderId ?? ""}:${o.shippingQuoteCop ?? ""}:${o.pagoPorVerificar ? 1 : 0}`;
  return [
    ...(["nuevos", "confirmados", "pagados", "despachados"] as const).map((k) => `${k}=${d.columns[k].map(fila).join(",")}`),
    `can=${d.cancelados.map(fila).join(",")}`,
    `hoy=${d.todayCount}/${d.todayTotalCop}`,
  ].join("|");
}

/** Cobro de la tienda sin pedido de Medusa: el pago (y con él el despacho) lo confirma Medusa. */
const esperaPagoDeTienda = (o: Pick<OrderListItem, "paymentMethod" | "medusaOrderId">) =>
  o.paymentMethod === "efipay_tienda" && !o.medusaOrderId;
const SOLO_LA_TIENDA = "Este cobro lo confirma la tienda cuando llega el pago";

/** A Pagados o Despachados no se suelta un cobro de la tienda que aún no se pagó. */
const columnaBloqueada = (o: OrderListItem | undefined, to: BoardColumnKey) =>
  !!o && esperaPagoDeTienda(o) && (to === "pagados" || to === "despachados");

/**
 * Acción primaria de siguiente paso para un pedido, según su columna. Un cobro de la tienda
 * no se confirma ni se marca pagado a mano: lo marca el pago de Medusa.
 */
function nextStep(col: BoardColumnKey, order: OrderListItem): { label: string; icon: typeof CheckIcon } | null {
  const esperaPagoTienda = esperaPagoDeTienda(order);
  if (esperaPagoTienda && (col === "nuevos" || col === "confirmados")) return null;
  if (col === "nuevos") return { label: "Confirmar", icon: CheckIcon };
  if (col === "confirmados") return { label: "Marcar pagado", icon: CreditCardIcon };
  if (col === "pagados") return { label: "Despachar", icon: TruckIcon };
  return null;
}

function OrderCard({
  order,
  column,
  isNew,
  onAdvance,
  advancing,
  draggable = false,
  onDragStart,
  onDragEnd,
  isDragging = false,
  onMove,
}: {
  order: OrderListItem;
  column: BoardColumnKey;
  isNew: boolean;
  onAdvance: (order: OrderListItem, column: BoardColumnKey) => void;
  advancing: boolean;
  draggable?: boolean;
  onDragStart?: (order: OrderListItem, column: BoardColumnKey) => void;
  onDragEnd?: () => void;
  isDragging?: boolean;
  onMove?: (order: OrderListItem, from: BoardColumnKey, to: BoardColumnKey) => void;
}) {
  const mins = minutesSince(order.createdAt);
  const urgent = column === "nuevos" && mins >= 10;
  const critical = column === "nuevos" && mins >= 20;
  const step = nextStep(column, order);
  const itemsSummary = order.items
    .map((i) => `${i.cantidad}× ${i.nombre}`)
    .join(" · ");

  return (
    <div
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", order.id);
        e.dataTransfer.effectAllowed = "move";
        onDragStart?.(order, column);
      }}
      onDragEnd={() => onDragEnd?.()}
      className={`group relative rounded-lg border bg-card p-3 shadow-sm transition-colors hover:border-primary/40 ${
        draggable ? "cursor-grab active:cursor-grabbing" : ""
      } ${isDragging ? "opacity-40" : ""} ${
        critical
          ? "border-red-300 dark:border-red-900"
          : urgent
            ? "border-amber-300 dark:border-amber-900"
            : ""
      } ${isNew ? "animate-in fade-in slide-in-from-top-2 duration-500 ring-1 ring-emerald-400/60" : ""}`}
    >
      <Link
        href={`/pedidos/${order.id}`}
        draggable={false}
        className="absolute inset-0"
        aria-label={`Ver pedido ${order.numero ?? ""}`}
      />
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-bold tabular-nums">#{order.numero ?? "—"}</span>
        <span
          className={`text-[11px] tabular-nums ${
            critical
              ? "font-semibold text-red-600"
              : urgent
                ? "font-semibold text-amber-600"
                : "text-muted-foreground"
          }`}
        >
          {formatRelativeTime(order.createdAt)}
        </span>
      </div>
      <div className="mt-0.5 truncate text-sm font-medium">
        {order.contactName || order.phone || "Sin contacto"}
      </div>
      {itemsSummary && (
        <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{itemsSummary}</div>
      )}
      {order.pagoPorVerificar && (
        <div className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <CreditCardIcon className="size-3" aria-hidden="true" />
          Pago por verificar
        </div>
      )}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold tabular-nums">{formatCop(order.totalCop)}</span>
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          {order.paymentMethod === "transferencia" ? (
            <span className="inline-flex items-center gap-1" title="Transferencia">
              <CreditCardIcon className="size-3" /> Transf.
            </span>
          ) : order.paymentMethod === "contraentrega" ? (
            <span className="inline-flex items-center gap-1" title="Contraentrega">
              <BanknoteIcon className="size-3" /> Efectivo
            </span>
          ) : null}
          {order.shippingQuoteCop != null && (
            <span className="inline-flex items-center gap-1" title="Envío cotizado">
              <TruckIcon className="size-3" />
              {formatCop(order.shippingQuoteCop)}
            </span>
          )}
          {order.shippingBarrio && (
            <span className="inline-flex max-w-24 items-center gap-0.5 truncate" title={order.shippingBarrio}>
              <MapPinIcon className="size-3 shrink-0" />
              <span className="truncate">{order.shippingBarrio}</span>
            </span>
          )}
        </div>
      </div>
      {onMove && (
        <select
          aria-label={`Mover pedido ${order.numero ?? ""} a otra columna`}
          value=""
          disabled={advancing}
          onChange={(e) => {
            const to = e.target.value as BoardColumnKey;
            if (to) onMove(order, column, to);
          }}
          className="relative z-10 mt-2 w-full rounded-md border bg-background px-1.5 py-1 text-[11px] text-muted-foreground"
        >
          <option value="">Mover a…</option>
          {COLUMNS.filter((c) => c.key !== column && !columnaBloqueada(order, c.key)).map((c) => (
            <option key={c.key} value={c.key}>
              {c.title}
            </option>
          ))}
        </select>
      )}
      {step && (
        <button
          type="button"
          disabled={advancing}
          onClick={(e) => {
            e.preventDefault();
            onAdvance(order, column);
          }}
          className="relative z-10 mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-md bg-primary py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <step.icon className="size-3.5" />
          {step.label}
        </button>
      )}
    </div>
  );
}

function idsDelTablero(d: OrdersBoardData): string[] {
  return [...Object.values(d.columns).flat(), ...d.cancelados].map((o) => o.id);
}

export function OrdersBoard({ initial }: { initial: OrdersBoardData }) {
  const router = useRouter();
  const [data, setData] = useState<OrdersBoardData>(initial);
  const [showHistory, setShowHistory] = useState(false);
  const [mobileTab, setMobileTab] = useState<BoardColumnKey>("nuevos");
  const [advancingId, setAdvancingId] = useState<string | null>(null);
  const [dragging, setDragging] = useState<{ id: string; from: BoardColumnKey } | null>(null);
  const [dragOver, setDragOver] = useState<BoardColumnKey | null>(null);
  const [, startTransition] = useTransition();
  // Los ids que ya se vieron en cualquier columna: solo un pedido que nunca estuvo se anuncia.
  const knownIds = useRef<Set<string>>(new Set(idsDelTablero(initial)));
  const firma = useRef(firmaTablero(initial));
  const fallos = useRef(0);
  const [offline, setOffline] = useState(false);
  const [newIds, setNewIds] = useState<Set<string>>(new Set());

  // Sin conexión: aviso discreto; si además la sesión venció, a /login.
  const alFallar = async () => {
    fallos.current += 1;
    setOffline(true);
    if (fallos.current < 2) return;
    try {
      const r = await fetch("/api/auth/get-session", { cache: "no-store" });
      const sesion = r.ok ? await r.json() : null;
      if (r.ok && !sesion) window.location.assign("/login");
    } catch {
      // sigue sin red: se reintenta en el próximo ciclo
    }
  };

  const aplicar = (fresh: OrdersBoardData) => {
    fallos.current = 0;
    setOffline(false);
    const incoming = new Set<string>();
    // Un cobro de la tienda en espera no es un "pedido nuevo": el cliente aún no paga.
    for (const o of fresh.columns.nuevos) {
      if (!knownIds.current.has(o.id) && !esperaPagoDeTienda(o)) incoming.add(o.id);
    }
    for (const id of idsDelTablero(fresh)) knownIds.current.add(id);
    if (incoming.size > 0) {
      setNewIds(incoming);
      toast.info(incoming.size === 1 ? "Pedido nuevo recibido" : `${incoming.size} pedidos nuevos`);
    }
    const nueva = firmaTablero(fresh);
    if (nueva === firma.current) return;
    firma.current = nueva;
    setData(fresh);
  };

  // Polling cada 20s (visible y online), resaltando pedidos nuevos
  useEffect(() => {
    const interval = setInterval(() => {
      if (document.hidden || !navigator.onLine) return;
      startTransition(async () => {
        try {
          aplicar(await getOrdersBoardData());
        } catch {
          await alFallar();
        }
      });
    }, POLL_MS);
    return () => clearInterval(interval);
  }, []);

  const refresh = () => {
    startTransition(async () => {
      try {
        aplicar(await getOrdersBoardData());
      } catch {
        await alFallar();
      }
    });
  };

  const advance = (order: OrderListItem, column: BoardColumnKey) => {
    setAdvancingId(order.id);
    startTransition(async () => {
      const res =
        column === "pagados"
          ? await setOrderDispatchedAction(order.id, true)
          : await updateOrderStatusAction(order.id, column === "nuevos" ? "confirmado" : "pagado");
      setAdvancingId(null);
      if ("error" in res) {
        toast.error(res.error);
        return;
      }
      toast.success(
        column === "nuevos"
          ? `Pedido #${order.numero ?? ""} confirmado`
          : column === "confirmados"
            ? `Pedido #${order.numero ?? ""} marcado pagado`
            : `Pedido #${order.numero ?? ""} despachado`,
      );
      refresh();
      router.refresh();
    });
  };

  // Drop de una card en otra columna: traduce el movimiento a acciones de estado.
  const moveTo = (to: BoardColumnKey, drag = dragging) => {
    if (!drag) return;
    const { id, from } = drag;
    setDragging(null);
    setDragOver(null);
    if (from === to) return;
    const order = data.columns[from].find((o) => o.id === id);
    if (!order) {
      toast.error("Ese pedido ya no está en esa columna; el tablero se actualizó");
      refresh();
      return;
    }
    if (columnaBloqueada(order, to)) {
      toast.error(SOLO_LA_TIENDA);
      return;
    }
    // Saltos de más de un paso (p. ej. Nuevos a Despachados) se confirman.
    const orden = COLUMNS.map((c) => c.key);
    if (Math.abs(orden.indexOf(to) - orden.indexOf(from)) > 1) {
      const nombre = (k: BoardColumnKey) => COLUMNS.find((c) => c.key === k)?.title ?? k;
      if (!window.confirm(`Pedido #${order.numero ?? ""}: de ${nombre(from)} a ${nombre(to)}, saltando pasos. ¿Seguro?`)) return;
    }
    setAdvancingId(id);
    startTransition(async () => {
      let res: { ok: true } | { error: string };
      if (to === "despachados") {
        // Despachar exige estar pagado: si viene de antes, avanza ambos pasos.
        if (from !== "pagados") {
          const r1 = await updateOrderStatusAction(id, "pagado");
          if ("error" in r1) {
            setAdvancingId(null);
            toast.error(r1.error);
            return;
          }
        }
        res = await setOrderDispatchedAction(id, true);
      } else if (from === "despachados") {
        const r1 = await setOrderDispatchedAction(id, false);
        if ("error" in r1) {
          setAdvancingId(null);
          toast.error(r1.error);
          return;
        }
        res =
          to === "pagados"
            ? { ok: true }
            : await updateOrderStatusAction(id, to === "confirmados" ? "confirmado" : "pendiente");
      } else {
        res = await updateOrderStatusAction(
          id,
          to === "nuevos" ? "pendiente" : to === "confirmados" ? "confirmado" : "pagado",
        );
      }
      setAdvancingId(null);
      if ("error" in res) {
        toast.error(res.error);
        return;
      }
      toast.success(
        `Pedido #${order.numero ?? ""} → ${COLUMNS.find((c) => c.key === to)?.title ?? to}`,
      );
      refresh();
      router.refresh();
    });
  };

  const columnSum = (key: BoardColumnKey) =>
    data.columns[key].reduce((a, o) => a + o.totalCop, 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 md:p-4">
      {/* Header del tablero */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-3">
          <h1 className="text-base font-semibold">Pedidos</h1>
          <span className="text-xs text-muted-foreground">
            Hoy: <b className="text-foreground">{data.todayCount}</b> pedidos ·{" "}
            <b className="text-foreground tabular-nums">{formatCop(data.todayTotalCop)}</b>
          </span>
        </div>
        {offline && (
          <span role="status" className="text-xs text-amber-600">
            Sin conexión, reintentando…
          </span>
        )}
        <button
          type="button"
          onClick={() => setShowHistory((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${
            showHistory ? "bg-accent font-medium" : "text-muted-foreground hover:bg-muted"
          }`}
        >
          <HistoryIcon className="size-3.5" />
          Cancelados{data.cancelados.length > 0 ? ` (${data.cancelados.length})` : ""}
        </button>
      </div>

      {showHistory ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {data.cancelados.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No hay pedidos cancelados</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {data.cancelados.map((o) => (
                <div key={o.id} className="opacity-70">
                  <OrderCard order={o} column="despachados" isNew={false} onAdvance={() => {}} advancing={false} />
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Tabs móvil */}
          <div className="flex rounded-lg border bg-muted/40 p-0.5 md:hidden">
            {COLUMNS.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setMobileTab(c.key)}
                className={`flex flex-1 items-center justify-center gap-1 rounded-md py-1.5 text-[11px] transition-colors ${
                  mobileTab === c.key ? "bg-background font-medium shadow-sm" : "text-muted-foreground"
                }`}
              >
                {c.title}
                <span className={`ml-0.5 rounded-full px-1 text-[10px] tabular-nums ${mobileTab === c.key ? c.accent : ""}`}>
                  {data.columns[c.key].length}
                </span>
              </button>
            ))}
          </div>

          {/* Tablero */}
          <div className="min-h-0 flex-1 overflow-x-auto">
            <div className="grid h-full min-w-0 grid-cols-1 gap-3 md:min-w-[860px] md:grid-cols-4">
              {COLUMNS.map((c) => {
                const orders = data.columns[c.key];
                return (
                  <div
                    key={c.key}
                    onDragOver={(e) => {
                      const arrastrado = dragging && data.columns[dragging.from].find((o) => o.id === dragging.id);
                      if (dragging && dragging.from !== c.key && !columnaBloqueada(arrastrado || undefined, c.key)) {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (dragOver !== c.key) setDragOver(c.key);
                      }
                    }}
                    onDragLeave={(e) => {
                      if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                      setDragOver((v) => (v === c.key ? null : v));
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      moveTo(c.key);
                    }}
                    className={`min-h-0 flex-col rounded-lg border bg-muted/20 transition-shadow ${
                      dragOver === c.key ? "bg-primary/5 ring-2 ring-primary/50" : ""
                    } ${mobileTab === c.key ? "flex" : "hidden md:flex"}`}
                  >
                    <div className="flex items-center justify-between border-b px-3 py-2">
                      <div className="flex items-center gap-1.5 text-xs font-medium">
                        <span className={`size-1.5 rounded-full ${c.dot}`} aria-hidden />
                        {c.title}
                        <span className="text-muted-foreground tabular-nums">({orders.length})</span>
                      </div>
                      {orders.length > 0 && c.key !== "despachados" && (
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {formatCop(columnSum(c.key))}
                        </span>
                      )}
                    </div>
                    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
                      {orders.length === 0 ? (
                        <div className="flex flex-col items-center gap-1.5 py-8 text-muted-foreground">
                          <c.icon className="size-5 opacity-40" />
                          <span className="text-xs">
                            {c.key === "nuevos" ? "Sin pedidos nuevos" : "Vacío"}
                          </span>
                        </div>
                      ) : (
                        orders.map((o) => (
                          <OrderCard
                            key={o.id}
                            order={o}
                            column={c.key}
                            isNew={newIds.has(o.id)}
                            onAdvance={advance}
                            advancing={advancingId === o.id}
                            draggable
                            onMove={(ord, from, to) => moveTo(to, { id: ord.id, from })}
                            isDragging={dragging?.id === o.id}
                            onDragStart={(ord, col) => setDragging({ id: ord.id, from: col })}
                            onDragEnd={() => {
                              setDragging(null);
                              setDragOver(null);
                            }}
                          />
                        ))
                      )}
                      {c.key === "despachados" && orders.length > 0 && (
                        <p className="flex items-center justify-center gap-1 py-1 text-[10px] text-muted-foreground">
                          <PackageCheckIcon className="size-3" /> Últimas 48 horas
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
