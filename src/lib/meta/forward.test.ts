import { beforeEach, describe, expect, it, vi } from "vitest";

const validate = vi.fn();
vi.mock("@/lib/security/validate-forward-url", () => ({ validateForwardUrl: (u: string) => validate(u) }));

import { forwardWebhook } from "./forward";

beforeEach(() => {
  validate.mockReset();
  validate.mockResolvedValue({ ok: true });
});

describe("forwardWebhook", () => {
  it("envía con redirect manual tras validar el host", async () => {
    const f = vi.fn(async () => new Response("ok"));
    await forwardWebhook(f as unknown as typeof fetch, "https://ejemplo.co/hook", "{}", {}, 0);
    expect(validate).toHaveBeenCalledWith("https://ejemplo.co/hook");
    expect(f).toHaveBeenCalledOnce();
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe("manual");
  });

  it("no envía si el host ya no es válido (p. ej. resuelve a IP privada)", async () => {
    validate.mockResolvedValue({ ok: false, error: "privada" });
    const f = vi.fn();
    await forwardWebhook(f as unknown as typeof fetch, "https://ejemplo.co/hook", "{}", {}, 0);
    expect(f).not.toHaveBeenCalled();
  });

  it("un redirect 302 no se sigue ni se reintenta", async () => {
    const f = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/x" } }));
    await forwardWebhook(f as unknown as typeof fetch, "https://ejemplo.co/hook", "{}", {}, 0);
    expect(f).toHaveBeenCalledOnce();
  });
});
