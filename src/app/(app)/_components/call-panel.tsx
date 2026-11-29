"use client";

import { useEffect, useRef, useState } from "react";
import { PhoneIcon, PhoneOffIcon, MicIcon, MicOffIcon } from "lucide-react";
import { toast } from "sonner";
import { CallSession, type CallState } from "./call-session";
import {
  pollRingingCallsAction,
  getIceServersAction,
  getCallOfferAction,
  acceptCallAction,
  rejectCallAction,
  terminateCallAction,
  placeCallAction,
  getCallAnswerAction,
  getCallStatusAction,
} from "../llamadas/actions";

const TERMINAL_CALL_STATUS = new Set(["missed", "completed", "rejected", "failed"]);

type Incoming = { id: string; phone: string; contactName: string | null; conversationId: string };

function beep() {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
    osc.onended = () => {
      void ctx.close().catch(() => {});
    };
    osc.start();
    osc.stop(ctx.currentTime + 0.42);
  } catch {
    /* silencioso */
  }
}

const POLL_VISIBLE_MS = 5000;
const POLL_HIDDEN_MS = 15000;

/** Detiene la grabación de la sesión y la sube. Best-effort: nunca rompe el colgado. */
async function finalizeAndUpload(callId: string | null | undefined, cs: CallSession | null | undefined) {
  if (!callId || !cs) return;
  try {
    const blob = await cs.stopRecording();
    if (!blob || blob.size === 0) return;
    await fetch(`/api/calls/${callId}/recording`, {
      method: "POST",
      body: blob,
      headers: { "content-type": "audio/webm" },
    });
  } catch (err) {
    console.error("No se pudo subir la grabación de la llamada", err);
  }
}

function notifyIncoming(name: string) {
  try {
    // Solo si el usuario ya dio permiso: nunca se pide solo.
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const n = new Notification("Llamada entrante", { body: name, tag: "lula-llamada", requireInteraction: true });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    /* silencioso */
  }
}

export function CallPanel() {
  const seen = useRef<Set<string>>(new Set());
  const session = useRef<CallSession | null>(null);
  const audioEl = useRef<HTMLAudioElement | null>(null);
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const [state, setState] = useState<CallState | "idle">("idle");
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [isOutbound, setIsOutbound] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const callIdRef = useRef<string | null>(null);
  const moduleOff = useRef(false);
  const atenderRef = useRef<HTMLButtonElement | null>(null);
  const baseTitle = useRef<string | null>(null);

  useEffect(() => {
    callIdRef.current = incoming?.id || null;
  }, [incoming?.id]);

  function reset() {
    setIncoming(null);
    setState("idle");
    setMuted(false);
    setSeconds(0);
    setIsOutbound(false);
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    session.current = null;
  }

  // Polling de llamadas entrantes (solo mientras estamos idle). Sigue con la pestaña
  // oculta (más espaciado) para poder avisar con Notification y el título.
  useEffect(() => {
    if (state !== "idle") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function tick() {
      if (cancelled || moduleOff.current) return;
      try {
        if (seen.current.size > 5000) seen.current.clear();
        const res = await pollRingingCallsAction();
        if (cancelled) return;
        if (!res.moduleActive) {
          moduleOff.current = true; // la org no tiene llamadas: no se vuelve a sondear
          return;
        }
        const fresh = res.calls.find((c) => !seen.current.has(c.id));
        if (fresh) {
          seen.current.add(fresh.id);
          beep();
          if (document.hidden) notifyIncoming(fresh.contactName || fresh.phone);
          setIncoming(fresh);
        }
      } catch {
        /* reintenta en el próximo tick */
      }
      if (!cancelled && !moduleOff.current) timer = setTimeout(tick, document.hidden ? POLL_HIDDEN_MS : POLL_VISIBLE_MS);
    }
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [state]);

  // Llamada entrante sonando: título de la pestaña y foco en "Atender".
  useEffect(() => {
    const ringing = !!incoming && state === "idle" && !isOutbound;
    if (ringing) {
      if (baseTitle.current === null) baseTitle.current = document.title;
      document.title = `Llamada entrante · ${incoming.contactName || incoming.phone}`;
      atenderRef.current?.focus();
    } else if (baseTitle.current !== null) {
      document.title = baseTitle.current;
      baseTitle.current = null;
    }
  }, [incoming, state, isOutbound]);

  // Cronómetro mientras connected
  useEffect(() => {
    if (state !== "connected") return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [state]);

  // Adjuntar el stream remoto al elemento de audio cuando conecta
  useEffect(() => {
    if (state === "connected" && audioEl.current && session.current?.remoteStream) {
      audioEl.current.srcObject = session.current.remoteStream;
    }
  }, [state]);

  // Cortar en Lula cuando la otra parte cuelga: el webhook marca la llamada como
  // terminal en la DB (terminate), no esperamos al timeout de WebRTC.
  useEffect(() => {
    const callId = incoming?.id;
    if (!callId || state === "ended") return;
    const t = setInterval(async () => {
      try {
        const res = await getCallStatusAction(callId);
        if ("status" in res && TERMINAL_CALL_STATUS.has(res.status)) {
          clearInterval(t);
          if (state === "connected") toast("El cliente colgó la llamada.");
          const cs = session.current;
          await finalizeAndUpload(callId, cs);
          cs?.hangup();
          reset();
        }
      } catch {
        /* reintenta en el próximo tick */
      }
    }, 2000);
    return () => clearInterval(t);
  }, [incoming?.id, state]);

  // Inicio de llamada saliente disparado por los botones "Llamar"
  useEffect(() => {
    async function onPlace(ev: Event) {
      const detail = (ev as CustomEvent<{ contactId: string; name?: string; phone?: string }>).detail;
      if (state !== "idle") return;
      setIsOutbound(true);
      setIncoming({ id: "", phone: detail.phone ?? "", contactName: detail.name ?? null, conversationId: "" });
      setState("connecting");
      const ice = await getIceServersAction();
      const cs: CallSession = new CallSession(ice as RTCIceServer[], (s) => {
        setState(s);
        if (s === "ended") {
          void finalizeAndUpload(callIdRef.current, cs);
          reset();
        }
      });
      session.current = cs;
      let offerSdp: string;
      try {
        offerSdp = await cs.offer();
      } catch (err) {
        console.error("No se pudo iniciar el audio saliente", err);
        toast.error("No se pudo acceder al micrófono. Revisa los permisos del navegador.");
        cs.hangup();
        reset();
        return;
      }
      const res = await placeCallAction(detail.contactId, offerSdp);
      if ("error" in res) {
        console.error("placeCall falló", res.error);
        toast.error(res.error);
        cs.hangup();
        reset();
        return;
      }
      setIncoming({ id: res.callId, phone: detail.phone ?? "", contactName: detail.name ?? null, conversationId: res.conversationId });
      // Poll del answer hasta que el usuario conteste, con tope (~60s) para no colgarse en "Llamando…"
      let tries = 0;
      pollRef.current = setInterval(async () => {
        tries += 1;
        if (tries > 30) {
          if (pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
          await terminateCallAction(res.callId).catch(() => {});
          toast("La persona no contestó la llamada.");
          session.current?.hangup();
          reset();
          return;
        }
        const ans = await getCallAnswerAction(res.callId);
        if ("sdp" in ans) {
          if (pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
          try {
            await session.current?.applyAnswer(ans.sdp);
          } catch (err) {
            console.error("applyAnswer falló", err);
            toast.error("No se pudo establecer el audio de la llamada.");
            session.current?.hangup();
            reset();
            return;
          }
          if (audioEl.current && session.current?.remoteStream) {
            audioEl.current.srcObject = session.current.remoteStream;
          }
        }
      }, 2000);
    }
    window.addEventListener("lula:place-call", onPlace as EventListener);
    return () => {
      window.removeEventListener("lula:place-call", onPlace as EventListener);
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [state]);

  async function onAccept() {
    if (!incoming) return;
    const [ice, offer] = await Promise.all([getIceServersAction(), getCallOfferAction(incoming.id)]);
    if ("error" in offer) {
      toast.error("No se pudo contestar la llamada (sin datos de la sesión).");
      reset();
      return;
    }
    const cs: CallSession = new CallSession(ice as RTCIceServer[], (s) => {
      setState(s);
      if (s === "ended") {
        void finalizeAndUpload(callIdRef.current, cs);
        reset();
      }
    });
    session.current = cs;
    let answerSdp: string;
    try {
      answerSdp = await cs.answer(offer.sdp);
    } catch (err) {
      // Permiso de micrófono denegado o getUserMedia falló.
      console.error("No se pudo iniciar el audio de la llamada", err);
      toast.error("No se pudo acceder al micrófono. Revisa los permisos del navegador.");
      cs.hangup();
      reset();
      return;
    }
    const res = await acceptCallAction(incoming.id, answerSdp);
    if ("error" in res) {
      toast.error(res.error);
      cs.hangup();
      reset();
      return;
    }
    if (audioEl.current && cs.remoteStream) audioEl.current.srcObject = cs.remoteStream;
  }

  async function onReject() {
    if (!incoming) return;
    await rejectCallAction(incoming.id);
    reset();
  }

  async function onHangup() {
    const current = incoming;
    const cs = session.current;
    if (current) await terminateCallAction(current.id);
    await finalizeAndUpload(current?.id, cs);
    cs?.hangup();
    reset();
  }

  function onToggleMute() {
    setMuted(session.current?.toggleMute() ?? false);
  }

  if (!incoming) return <audio ref={audioEl} autoPlay className="hidden" />;

  const name = incoming.contactName || incoming.phone;
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");

  const ringing = state === "idle" && !isOutbound;

  return (
    <div
      role={ringing ? "alertdialog" : "region"}
      aria-live={ringing ? "assertive" : "polite"}
      aria-label={ringing ? `Llamada entrante de ${name}` : `Llamada con ${name}`}
      className="fixed bottom-4 right-4 z-50 w-72 rounded-xl border border-border bg-background p-4 shadow-lg"
    >
      <audio ref={audioEl} autoPlay className="hidden" />
      <div className="text-sm font-semibold">{name}</div>
      <div className="text-xs text-muted-foreground">
        {state === "connected"
          ? `En llamada · ${mm}:${ss}`
          : state === "connecting"
            ? isOutbound
              ? "Llamando…"
              : "Conectando…"
            : state === "idle"
              ? "Llamada entrante…"
              : "Finalizando…"}
      </div>
      <div className="mt-3 flex items-center gap-2">
        {state === "idle" ? (
          <>
            <button
              type="button"
              ref={atenderRef}
              onClick={onAccept}
              className="flex flex-1 items-center justify-center gap-1 rounded-md bg-emerald-600 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-700"
            >
              <PhoneIcon className="size-4" /> Atender
            </button>
            <button
              type="button"
              onClick={onReject}
              className="flex flex-1 items-center justify-center gap-1 rounded-md bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-700"
            >
              <PhoneOffIcon className="size-4" /> Rechazar
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onToggleMute}
              aria-pressed={muted}
              className="flex flex-1 items-center justify-center gap-1 rounded-md border border-border px-3 py-2 text-xs font-medium hover:bg-muted"
            >
              {muted ? <MicOffIcon className="size-4" /> : <MicIcon className="size-4" />}
              {muted ? "Activar" : "Silenciar"}
            </button>
            <button
              type="button"
              onClick={onHangup}
              className="flex flex-1 items-center justify-center gap-1 rounded-md bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-700"
            >
              <PhoneOffIcon className="size-4" /> Colgar
            </button>
          </>
        )}
      </div>
    </div>
  );
}
