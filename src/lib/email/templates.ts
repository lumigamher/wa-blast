const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** Correo transaccional con botón, en estilos en línea (los clientes de correo ignoran <style>). */
export function emailWithButton(opts: {
  heading: string;
  /** Párrafo ya seguro (puede llevar HTML propio); escapa tú lo que venga de usuarios. */
  bodyHtml: string;
  buttonLabel: string;
  url: string;
  footer?: string;
}): string {
  const url = escapeHtml(opts.url);
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#18181b">
<h1 style="font-size:20px;margin:0 0 12px">${escapeHtml(opts.heading)}</h1>
<p style="font-size:15px;line-height:1.5;margin:0 0 20px">${opts.bodyHtml}</p>
<p style="margin:0 0 20px"><a href="${url}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-size:15px">${escapeHtml(opts.buttonLabel)}</a></p>
<p style="font-size:12px;line-height:1.5;color:#52525b;margin:0 0 8px">Si el botón no funciona, copia y pega este enlace en tu navegador:<br><span style="word-break:break-all">${url}</span></p>
<p style="font-size:12px;line-height:1.5;color:#52525b;margin:0">${escapeHtml(opts.footer ?? "Si no fuiste tú, ignora este correo.")}</p>
</div>`;
}
