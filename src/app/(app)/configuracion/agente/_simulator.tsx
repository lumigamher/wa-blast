"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { BotIcon, MessageCircleIcon, RotateCcwIcon, SendHorizontalIcon, XIcon } from "lucide-react";
import { WhatsAppText } from "@/components/whatsapp-text";
import { HISTORIAL_MAX, type SimEvento, type SimMensaje } from "@/lib/agent/simulate-shared";
import { simulateAgentAction } from "./actions";

type Item =
  | { id: string; tipo: "cliente"; text: string }
  | { id: string; tipo: "agente"; text: string }
  | { id: string; tipo: "foto"; url: string; caption: string }
  | { id: string; tipo: "nota"; text: string }
  | { id: string; tipo: "error"; text: string };

const NOMBRES: Record<string, string> = {
  crear_pedido: "crear el pedido",
  recopilar_datos: "guardar los datos del cliente",
  guardar_direccion_envio: "guardar la dirección",
  registrar_pago: "registrar el pago",
  generar_link_pago: "generar el link de pago",
  enviar_checkout: "enviar el link de compra",
  enviar_qr_pago: "enviar el QR de pago",
  enviar_archivo: "enviar un archivo",
  agendar_cita: "agendar la cita",
};

let contador = 0;
const nuevoId = () => `s${++contador}`;

function notaDe(e: Extract<SimEvento, { tipo: "simulada" }>): string {
  return `Aquí el agente iba a ${NOMBRES[e.herramienta] ?? `usar ${e.herramienta}`}. En la prueba no se guarda ni se envía.`;
}

/** Lo que va al modelo: solo lo que se dijo, en orden, y los últimos mensajes. */
function historialDe(items: Item[]): SimMensaje[] {
  return items
    .flatMap((i): SimMensaje[] =>
      i.tipo === "cliente" ? [{ role: "user", text: i.text }] : i.tipo === "agente" ? [{ role: "assistant", text: i.text }] : [],
    )
    .slice(-HISTORIAL_MAX);
}

/**
 * Burbuja para conversar con el agente como si fueras un cliente. Usa el prompt,
 * el catálogo y las herramientas reales; nada sale por WhatsApp.
 */
export function AgentSimulator({ agentName }: { agentName: string }) {
  const panelId = useId();
  const tituloId = `${panelId}-titulo`;
  const panelRef = useRef<HTMLDialogElement>(null);
  const botonRef = useRef<HTMLButtonElement>(null);
  const entradaRef = useRef<HTMLTextAreaElement>(null);
  const finRef = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [texto, setTexto] = useState("");
  const [pendiente, startTransition] = useTransition();

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    // Popover manual: no se cierra al tocar la página (se prueba mientras se edita el prompt),
    // así que el foco se mueve a mano al abrir y vuelve al botón al cerrar.
    const alCambiar = (e: Event) => {
      if ((e as ToggleEvent).newState === "open") entradaRef.current?.focus();
      else if (panel.contains(document.activeElement) || document.activeElement === document.body) botonRef.current?.focus();
    };
    panel.addEventListener("toggle", alCambiar);
    return () => panel.removeEventListener("toggle", alCambiar);
  }, []);

  useEffect(() => {
    finRef.current?.scrollIntoView({ block: "end" });
  }, [items, pendiente]);

  function enviar() {
    const msg = texto.trim();
    if (!msg || pendiente) return;
    const conCliente: Item[] = [...items, { id: nuevoId(), tipo: "cliente", text: msg }];
    setItems(conCliente);
    setTexto("");
    startTransition(async () => {
      const res = await simulateAgentAction(historialDe(conCliente)).catch(() => ({
        ok: false as const,
        error: "No hubo respuesta del servidor. Intenta de nuevo.",
      }));
      setItems((prev) => {
        if (!res.ok) return [...prev, { id: nuevoId(), tipo: "error", text: res.error }];
        const extra: Item[] = res.eventos.map((e) =>
          e.tipo === "foto"
            ? { id: nuevoId(), tipo: "foto", url: e.url, caption: e.caption }
            : { id: nuevoId(), tipo: "nota", text: notaDe(e) },
        );
        if (res.reply) extra.push({ id: nuevoId(), tipo: "agente", text: res.reply });
        if (res.escalado) extra.push({ id: nuevoId(), tipo: "nota", text: "El agente pasó la conversación a un humano. Con un cliente real, aquí se pausa la IA." });
        if (!res.reply && !extra.length) extra.push({ id: nuevoId(), tipo: "nota", text: "El agente no respondió nada." });
        return [...prev, ...extra];
      });
    });
  }

  return (
    <>
      <button
        ref={botonRef}
        type="button"
        popoverTarget={panelId}
        aria-label="Probar el agente"
        className="fixed right-4 bottom-4 z-40 flex size-14 items-center justify-center rounded-full bg-emerald-600 text-white shadow-lg transition-[background-color,transform] outline-none hover:bg-emerald-700 focus-visible:ring-4 focus-visible:ring-emerald-500/40 active:scale-95 motion-reduce:transition-none sm:right-6 sm:bottom-6"
      >
        <MessageCircleIcon className="size-6" aria-hidden="true" />
      </button>

      <dialog
        ref={panelRef}
        id={panelId}
        popover="manual"
        aria-labelledby={tituloId}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            panelRef.current?.hidePopover();
          }
        }}
        className="fixed inset-auto right-4 bottom-20 m-0 flex h-[min(36rem,calc(100dvh-7rem))] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border bg-background p-0 text-foreground shadow-2xl not-open:hidden sm:right-6 sm:bottom-24"
      >
        <header className="flex items-start gap-3 border-b px-4 py-3">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-200">
            <BotIcon className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={tituloId} className="truncate text-sm font-semibold">
              Probar a {agentName || "tu agente"}
            </h2>
            <p className="text-xs text-muted-foreground">Escríbele como un cliente. Nada sale por WhatsApp.</p>
          </div>
          <button
            type="button"
            onClick={() => setItems([])}
            disabled={pendiente || !items.length}
            aria-label="Empezar de nuevo"
            title="Empezar de nuevo"
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40"
          >
            <RotateCcwIcon className="size-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            popoverTarget={panelId}
            popoverTargetAction="hide"
            aria-label="Cerrar"
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <XIcon className="size-4" aria-hidden="true" />
          </button>
        </header>

        <div role="log" aria-live="polite" aria-label="Conversación de prueba" className="flex-1 space-y-2 overflow-y-auto overscroll-contain bg-muted/40 px-3 py-4">
          {!items.length && (
            <p className="mx-auto max-w-[16rem] pt-8 text-center text-xs text-muted-foreground">
              Usa el prompt, el catálogo y las herramientas que tiene activas el agente. Pedidos, pagos y citas se simulan: no se guardan, así que los pasos que dependen de ellos pueden variar frente a un chat real.
            </p>
          )}
          {items.map((i) => {
            if (i.tipo === "cliente")
              return (
                <div key={i.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-lg bg-emerald-100 px-3 py-2 text-sm break-words whitespace-pre-wrap shadow-[0_1px_0.5px_rgba(0,0,0,0.13)] dark:bg-emerald-900">
                    {i.text}
                  </div>
                </div>
              );
            if (i.tipo === "agente")
              return (
                <div key={i.id} className="flex">
                  <div className="max-w-[85%] rounded-lg bg-background px-3 py-2 text-sm break-words shadow-[0_1px_0.5px_rgba(0,0,0,0.13)]">
                    <WhatsAppText text={i.text} />
                  </div>
                </div>
              );
            if (i.tipo === "foto")
              return (
                <figure key={i.id} className="max-w-[85%] overflow-hidden rounded-lg bg-background shadow-[0_1px_0.5px_rgba(0,0,0,0.13)]">
                  {/* eslint-disable-next-line @next/next/no-img-element -- fotos de cualquier catálogo, sin dominios fijos */}
                  <img src={i.url} alt={i.caption.split("\n")[0]} loading="lazy" referrerPolicy="no-referrer" className="aspect-square w-full bg-muted object-cover" />
                  <figcaption className="px-3 py-2 text-sm">
                    <WhatsAppText text={i.caption} />
                  </figcaption>
                </figure>
              );
            return (
              <p
                key={i.id}
                role={i.tipo === "error" ? "alert" : undefined}
                className={`mx-auto max-w-[90%] rounded-md px-3 py-1.5 text-center text-xs ${
                  i.tipo === "error" ? "bg-destructive/10 text-destructive" : "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                }`}
              >
                {i.text}
              </p>
            );
          })}
          {pendiente && <p className="text-xs text-muted-foreground">{agentName || "El agente"} está escribiendo…</p>}
          <div ref={finRef} />
        </div>

        <form
          className="flex items-end gap-2 border-t p-3"
          onSubmit={(e) => {
            e.preventDefault();
            enviar();
          }}
        >
          <label htmlFor={`${panelId}-entrada`} className="sr-only">
            Mensaje
          </label>
          <textarea
            id={`${panelId}-entrada`}
            ref={entradaRef}
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                enviar();
              }
            }}
            rows={1}
            maxLength={4000}
            placeholder="Escribe un mensaje"
            className="field-sizing-content max-h-32 min-h-9 flex-1 resize-none rounded-lg border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          <button
            type="submit"
            disabled={pendiente || !texto.trim()}
            aria-label="Enviar"
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white outline-none hover:bg-emerald-700 focus-visible:ring-3 focus-visible:ring-emerald-500/40 disabled:opacity-40"
          >
            <SendHorizontalIcon className="size-4" aria-hidden="true" />
          </button>
        </form>
      </dialog>
    </>
  );
}
