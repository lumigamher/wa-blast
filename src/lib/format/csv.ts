/** BOM UTF-8: sin él Excel muestra mal las tildes. */
export const CSV_BOM = "﻿";

/**
 * Celda CSV segura: neutraliza fórmulas (=, +, -, @, tab, CR al inicio) anteponiendo
 * una comilla simple, y escapa comillas y saltos de línea. Los teléfonos puros
 * (+573001234567) no se tocan porque no pueden ser una fórmula.
 */
export function csvSafe(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^\+?\d[\d ]*$/.test(s)) s = `'${s}`;
  s = s.replace(/\r\n|\r|\n/g, " ");
  return /[",;\t]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function csvLine(cells: (string | number | null | undefined)[]): string {
  return cells.map(csvSafe).join(",");
}

export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  return `${CSV_BOM}${[csvLine(header), ...rows.map(csvLine)].join("\n")}\n`;
}
