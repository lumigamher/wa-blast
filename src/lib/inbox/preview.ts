import { stripWhatsAppFormat } from "@/lib/format/whatsapp-render";

const ETIQUETA_TIPO: Record<string, string> = {
  image: "Foto",
  audio: "Audio",
  video: "Video",
  sticker: "Sticker",
  document: "Documento",
  location: "Ubicación",
  contacts: "Contacto",
  contact: "Contacto",
  template: "Plantilla",
};

/**
 * Texto de la vista previa de un chat en la lista. Si el último mensaje no
 * tiene texto (foto, nota de voz, sticker…) se nombra por su tipo.
 */
export function previewTexto(
  body: string | null | undefined,
  type: string | null | undefined,
): string {
  const texto = stripWhatsAppFormat(body ?? "").trim();
  if (texto) return texto;
  // WhatsApp no distingue nota de voz de audio en el webhook de forma fiable: se muestra "Nota de voz".
  if (type === "audio") return "Nota de voz";
  if (type && ETIQUETA_TIPO[type]) return ETIQUETA_TIPO[type];
  return "(sin mensaje)";
}
