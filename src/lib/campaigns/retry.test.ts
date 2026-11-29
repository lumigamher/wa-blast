import { describe, expect, it } from "vitest";
import { isDoubtfulError, splitRetryRows } from "./retry";

const row = (status: string, error: string | null) => ({ status, error }) as never;

describe("reintento (CA-13)", () => {
  it("separa dudosas de seguras y descarta bajas", () => {
    const { safe, doubtful } = splitRetryRows([
      row("failed", "OAuthException: x"),
      row("failed", "Envío interrumpido; revisa antes de reintentar"),
      row("failed", "The operation timed out"),
      row("failed", "El contacto se dio de baja"),
      row("skipped", "Envío detenido: no se envió"),
    ]);
    expect(safe).toHaveLength(2);
    expect(doubtful).toHaveLength(2);
    expect(isDoubtfulError(null)).toBe(false);
  });
});
