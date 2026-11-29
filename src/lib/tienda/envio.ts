// Copia de la vitrina: si cambia allá, cambia aquí.
export type OpcionEnvio = {
  id: string
  nombre: string
  precio: number
  codigo: string
  ciudadOrigen: string | null
  perfil: string | null
}

/** La opción que cotiza Envia: el precio lo elige el comprador, no es tarifa. */
export const TRANSPORTADORA = "transportadora"

const llano = (t: string) =>
  t
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[,.]?\s*d\.?\s?c\.?$/, "")
    .trim()

/** Tarifa local si llega a la ciudad de despacho; si no, la del país. */
export function elegirEnvio(
  opciones: OpcionEnvio[],
  ciudad: string,
): OpcionEnvio | null {
  const local = opciones.find(
    (o) =>
      o.codigo === "ciudad" &&
      o.ciudadOrigen &&
      llano(o.ciudadOrigen) === llano(ciudad),
  )
  return (
    local ??
    opciones.find(
      (o) => o.codigo !== "ciudad" && o.codigo !== TRANSPORTADORA,
    ) ??
    null
  )
}

/**
 * Un envío por cada perfil que la bolsa necesita; `null` si a alguno no llegamos.
 * Sin perfiles (nada que despachar) vale cualquier tarifa.
 */
export function elegirEnvios(
  opciones: OpcionEnvio[],
  perfiles: string[],
  ciudad: string,
): OpcionEnvio[] | null {
  if (!perfiles.length) {
    const una = elegirEnvio(opciones, ciudad)
    return una && [una]
  }
  const elegidas = perfiles.map((perfil) =>
    elegirEnvio(
      opciones.filter((o) => o.perfil === perfil),
      ciudad,
    ),
  )
  return elegidas.every((o) => o !== null) ? elegidas : null
}
