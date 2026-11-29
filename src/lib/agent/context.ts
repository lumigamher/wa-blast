import type { LlmMessage } from "./providers/types";

const GLOBAL_RULES = `Reglas:
- Responde en español, natural y breve, como un humano por WhatsApp.
- Escribes por WhatsApp, que NO entiende markdown normal. Usa su formato:
  *negrita* con UN solo asterisco, _cursiva_, ~tachado~ y triple acento grave
  para bloques de código. Nunca uses **doble asterisco**, ni ## títulos, ni
  enlaces tipo [texto](url): en WhatsApp se ven los símbolos literales y queda
  feo. Para un enlace, escribe la URL sola.
- Para cualquier cálculo, búsqueda o acción usa SIEMPRE una herramienta; nunca inventes números ni datos.
- Si no puedes resolver algo o el cliente pide una persona, usa la herramienta escalar_a_humano.`;

/**
 * Reglas integradas del flujo de pedidos: NO dependen del prompt que escriba
 * cada negocio. Se inyectan solo si la org tiene las tools activas, y se
 * adaptan a cuáles (dirección, cotización, pagos).
 */
function buildOrderFlowRules(toolNames: string[]): string {
  if (!toolNames.includes("crear_pedido")) return "";
  const hasDireccion = toolNames.includes("guardar_direccion_envio");
  const hasCotizar = toolNames.includes("cotizar_envio");
  const hasPagos = [
    "medios_de_pago",
    "generar_link_pago",
    "enviar_qr_pago",
    "registrar_pago",
    "enviar_checkout",
  ].some((t) => toolNames.includes(t));

  const pasos: string[] = [
    "1. Arma el pedido con crear_pedido apenas el cliente defina qué quiere; confirma productos y cantidades.",
  ];
  if (hasDireccion) {
    pasos.push(
      `${pasos.length + 1}. Pide SIEMPRE la dirección de entrega (dirección, barrio, ciudad, quién recibe y su teléfono) antes de cerrar el pedido, y guárdala con guardar_direccion_envio. Si la ficha del cliente o el pedido ya traen dirección, no la vuelvas a pedir: confírmala en una línea ("¿te lo enviamos a …?").`,
    );
  }
  if (hasCotizar) {
    pasos.push(
      `${pasos.length + 1}. Cotiza el envío con cotizar_envio en cuanto sepas la ciudad de destino, e informa al cliente el costo y el tiempo de entrega ANTES de hablar de pago. El total a cobrar es productos + envío.`,
    );
  }
  if (hasPagos) {
    pasos.push(
      `${pasos.length + 1}. Solo cuando la dirección esté confirmada${hasCotizar ? " y el envío cotizado" : ""}, informa el total final y ofrece el medio de pago.`,
    );
  }

  return (
    `\n\n## Flujo de pedidos (síguelo siempre, en este orden)\n` +
    pasos.join("\n") +
    `\n- Nunca des un pedido por cerrado sin dirección de entrega confirmada${hasCotizar ? " ni sin haber informado el costo de envío" : ""}.`
  );
}

/**
 * Guardas del cobro en la tienda: las herramientas opciones_envio_tienda y
 * cobrar_en_tienda mandan las cifras ellas mismas; el modelo no escribe dinero.
 */
const COBRO_TIENDA_RULES = `\n\n## Cobro en la tienda
- Precios, envío y totales los envía solo la herramienta. Nunca escribas una cifra de dinero.
- Para vender: busca el producto, pide nombre completo, correo, dirección, ciudad y departamento, y llama opciones_envio_tienda.
- Si la ficha del cliente ya trae nombre, correo o dirección, confírmalos en una línea en vez de pedirlos de nuevo.
- Cuando el cliente elija el envío, llama cobrar_en_tienda con el número de la opción que eligió el cliente.
- Si te preguntan el total, di que va en el resumen que le llegó.
- Si quiere pagar en efectivo o por Bre-B, mándalo a luladev.com con enviar_checkout.`;

export function buildSystemPrompt(config: {
  name: string;
  systemPrompt: string;
  knowledge?: string;
  customerProfile?: string;
  toolNames?: string[];
  /** Ya le escribimos al cliente hace poco: el modelo no debe volver a saludar. */
  conversacionEnCurso?: boolean;
}): string {
  let out = `Eres ${config.name}, un asistente de WhatsApp.\n\n${config.systemPrompt}\n\n${GLOBAL_RULES}`;
  if (config.toolNames?.length) {
    // Con cobro en tienda, la sección de cobro manda: el flujo de pedidos
    // le pide al modelo informar totales y costos, y eso lo hace la herramienta.
    if (config.toolNames.includes("cobrar_en_tienda")) {
      out += COBRO_TIENDA_RULES;
    } else {
      out += buildOrderFlowRules(config.toolNames);
    }
  }
  if (config.conversacionEnCurso) out += CONVERSACION_EN_CURSO;
  if (config.customerProfile && config.customerProfile.trim()) {
    out += `\n\n## Ficha del cliente (lo que ya sabemos — úsala, no vuelvas a preguntar lo que ya está):\n${config.customerProfile.trim()}`;
  }
  if (config.knowledge && config.knowledge.trim()) {
    out += `\n\nInformación de la empresa (úsala para responder; si la respuesta no está aquí, dilo o escala, no inventes):\n${config.knowledge.trim()}`;
  }
  return out;
}

/**
 * Sin esto el modelo ve el historial pero no sabe que la conversación sigue
 * abierta: con el nombre del cliente en la ficha y un prompt que dice "tu
 * primera respuesta empieza con tu presentación", abre cada mensaje con
 * "Hola Laura," como si arrancara de cero.
 */
const CONVERSACION_EN_CURSO = `\n\n## Conversación en curso
Ya saludaste y te presentaste en esta conversación. NO vuelvas a saludar (nada de "Hola", "Hola <nombre>", "Buenas") ni a presentarte otra vez: responde directo a lo último que dijo el cliente, como quien sigue un chat que ya va andando. El nombre del cliente úsalo solo de vez en cuando, nunca para abrir cada mensaje.`;

/** Tiempo sin escribirle al cliente tras el cual volver a saludar es natural. */
export const VENTANA_CONVERSACION_MS = 12 * 60 * 60 * 1000;

const MARCA = String.raw`(?:\*{1,2}|_{1,2})?`;
const NOMBRE = String.raw`(?:\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñü]+(?:[\s-][A-ZÁÉÍÓÚÑ][a-záéíóúñü]+)?)?`;
const SALUDO = String.raw`(?:[Hh]ola|[Bb]uenas\s+(?:tardes|noches)|[Bb]uen(?:os)?\s+d[ií]as|[Bb]uenas|[Hh]ey)`;
// El saludo solo cuenta si lo cierra un signo o 👋 ("Hola Laura," "¡Hola!"):
// así "Buenas noticias, …" u "Hola Recuerda que…" no se tocan.
const SALUDO_INICIAL = new RegExp(
  String.raw`^\s*${MARCA}\s*¡?\s*${SALUDO}${NOMBRE}\s*${MARCA}\s*(?:[,.!]+|👋)[\s,.!👋]*`,
  "u",
);

/**
 * Respaldo por si el modelo saluda igual estando la conversación en curso
 * (los modelos chicos se pegan del nombre de la ficha): quita el saludo del
 * comienzo y deja el resto con mayúscula inicial. Si no queda nada después del
 * saludo, devuelve el texto tal cual.
 */
export function quitarSaludoRepetido(texto: string): string {
  const m = texto.match(SALUDO_INICIAL);
  if (!m) return texto;
  const resto = texto.slice(m[0].length);
  if (!/[\p{L}\p{N}]/u.test(resto)) return texto;
  return resto.charAt(0).toUpperCase() + resto.slice(1);
}

export function toLlmHistory(
  msgs: { direction: "in" | "out"; body: string | null }[],
): LlmMessage[] {
  return msgs
    .filter((m) => m.body && m.body.trim() !== "")
    .map((m) =>
      m.direction === "in"
        ? { role: "user" as const, content: m.body as string }
        : { role: "assistant" as const, content: m.body as string },
    );
}
