"use client";

import { useEffect } from "react";
import { markReadAction } from "../../../actions";

/**
 * Marca el chat como leído al abrirlo y cada vez que llega un entrante nuevo
 * (`lastInboundId` cambia) mientras sigue abierto. Después avisa a la lista
 * para que el contador baje enseguida.
 */
export function MarkReadOnOpen({
  conversationId,
  lastInboundId,
}: {
  conversationId: string;
  lastInboundId?: string | null;
}) {
  useEffect(() => {
    // markReadAction maneja el leído interno y el recibo en Meta (best-effort).
    markReadAction(conversationId)
      .catch(() => {
        // El leído local ya se aplicó al renderizar el hilo.
      })
      .finally(() => {
        window.dispatchEvent(new CustomEvent("lula:inbox-refresh"));
      });
  }, [conversationId, lastInboundId]);

  return null;
}
