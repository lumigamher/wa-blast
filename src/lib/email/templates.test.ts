import { describe, expect, it } from "vitest";
import { emailWithButton, escapeHtml } from "./templates";

describe("escapeHtml", () => {
  it("escapa los caracteres peligrosos", () => {
    expect(escapeHtml(`<img src=x onerror="a">&'`)).toBe("&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;");
  });
});

describe("emailWithButton", () => {
  it("incluye botón, enlace de respaldo y escapa la URL", () => {
    const html = emailWithButton({ heading: "Hola", bodyHtml: "Texto", buttonLabel: "Ir", url: "https://x.co/a?b=1&c=2" });
    expect(html).toContain("Ir</a>");
    expect(html).toContain("https://x.co/a?b=1&amp;c=2");
    expect(html).toContain("Si no fuiste tú");
  });
});
