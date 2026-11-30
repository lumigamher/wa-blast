/**
 * Tope global de líneas por minuto: el endpoint es público y sin esto un bucle
 * de POST llena el journal. Lo que pase del tope se cuenta y se resume en una
 * sola línea al abrir la ventana siguiente.
 */
const MAX_LINEAS_POR_MINUTO = 60;
const VENTANA_MS = 60_000;
let ventanaDesde = 0;
let lineasEnVentana = 0;
let descartados = 0;

/** true si todavía se puede escribir una línea en esta ventana. */
export function cupoDeLog(ahora = Date.now()): boolean {
  if (ahora - ventanaDesde >= VENTANA_MS) {
    if (descartados > 0) console.warn("[csp-report]", JSON.stringify({ descartadosPorTope: descartados }));
    ventanaDesde = ahora;
    lineasEnVentana = 0;
    descartados = 0;
  }
  if (lineasEnVentana >= MAX_LINEAS_POR_MINUTO) {
    descartados++;
    return false;
  }
  lineasEnVentana++;
  return true;
}

/** Solo para pruebas. */
export function reiniciarCupo(): void {
  ventanaDesde = 0;
  lineasEnVentana = 0;
  descartados = 0;
}
