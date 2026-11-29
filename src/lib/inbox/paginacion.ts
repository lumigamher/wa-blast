// Bandeja por páginas: con cientos de chats no se baja todo de golpe.

/** Chats por página en la bandeja (la primera y cada "cargar más"). */
export const CHATS_POR_PAGINA = 50;

/** Mensajes que se abren de un chat; "Ver anteriores" suma otro tanto. */
export const MENSAJES_POR_CHAT = 200;

/** Tope de mensajes por chat aunque se pidan más por la URL. */
export const MENSAJES_MAXIMO = 5000;

/** Último chat de una página: el siguiente pide los de antes de este. */
export type CursorBandeja = { lastMessageAt: number; id: string };

/**
 * El refresco solo vuelve a pedir la primera página. Esa va arriba tal cual
 * (trae lo nuevo y lo que cambió de puesto) y debajo se conserva lo que el
 * usuario ya había bajado con "cargar más", sin repetir chats.
 */
export function mezclarPrimeraPagina<T extends { id: string }>(cargados: T[], primera: T[]): T[] {
  const enPrimera = new Set(primera.map((c) => c.id));
  return [...primera, ...cargados.filter((c) => !enPrimera.has(c.id))];
}

/** Lee ?mensajes= de la URL y lo deja entre el mínimo y el tope. */
export function limiteMensajes(valor: string | string[] | undefined): number {
  const n = Number(Array.isArray(valor) ? valor[0] : valor);
  if (!Number.isFinite(n) || n < MENSAJES_POR_CHAT) return MENSAJES_POR_CHAT;
  return Math.min(Math.floor(n), MENSAJES_MAXIMO);
}
