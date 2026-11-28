// Tipos y límites del simulador del agente que comparten el panel (cliente) y el servidor.

/** Mensajes de la prueba que ve el modelo; el panel manda solo los últimos. */
export const HISTORIAL_MAX = 20;

export type SimMensaje = { role: "user" | "assistant"; text: string };

/** Lo que el agente hizo además de escribir: una foto que mandó o una acción que en el simulador no se ejecuta. */
export type SimEvento =
  | { tipo: "foto"; url: string; caption: string }
  | { tipo: "simulada"; herramienta: string };

export type SimRespuesta =
  | { ok: true; reply: string | null; escalado: boolean; eventos: SimEvento[]; herramientas: string[] }
  | { ok: false; error: string };
