import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { atenderAvisoPedido } from "@/lib/tienda/aviso-pedido";
import { POST } from "./route";

const SECRETO = "s".repeat(32);
const entorno = vi.hoisted(() => ({ LULA_TIENDA_WEBHOOK_SECRET: undefined as string | undefined }));

vi.mock("@/lib/env", () => ({ env: entorno }));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/tienda/aviso-pedido", async (original) => ({
  ...(await original<typeof import("@/lib/tienda/aviso-pedido")>()),
  atenderAvisoPedido: vi.fn(async () => ({ status: 200 })),
}));

const AVISO = { orderId: "order_1", displayId: 1234, cartId: "cart_1", total: 77700, metadata: { lula_pedido_id: "p1" } };

function pedir(cuerpo: string, firma?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (firma) headers["x-lula-firma"] = firma;
  return new Request("http://lula.test/api/webhook/tienda-pedido", { method: "POST", body: cuerpo, headers });
}
const firmar = (c: string) => createHmac("sha256", SECRETO).update(c).digest("hex");

describe("POST /api/webhook/tienda-pedido", () => {
  afterEach(() => {
    entorno.LULA_TIENDA_WEBHOOK_SECRET = undefined;
    vi.clearAllMocks();
  });

  it("sin secreto responde 503", async () => {
    const c = JSON.stringify(AVISO);
    expect((await POST(pedir(c, firmar(c)))).status).toBe(503);
  });

  it("firma mala responde 401", async () => {
    entorno.LULA_TIENDA_WEBHOOK_SECRET = SECRETO;
    expect((await POST(pedir(JSON.stringify(AVISO), "a".repeat(64)))).status).toBe(401);
    expect((await POST(pedir(JSON.stringify(AVISO)))).status).toBe(401);
    expect(atenderAvisoPedido).not.toHaveBeenCalled();
  });

  it("cuerpo inválido responde 400", async () => {
    entorno.LULA_TIENDA_WEBHOOK_SECRET = SECRETO;
    const c = JSON.stringify({ ...AVISO, displayId: "1234" });
    expect((await POST(pedir(c, firmar(c)))).status).toBe(400);
    const roto = "{no es json";
    expect((await POST(pedir(roto, firmar(roto)))).status).toBe(400);
    expect(atenderAvisoPedido).not.toHaveBeenCalled();
  });

  it("aviso válido pasa al handler y devuelve su estado", async () => {
    entorno.LULA_TIENDA_WEBHOOK_SECRET = SECRETO;
    vi.mocked(atenderAvisoPedido).mockResolvedValueOnce({ status: 404 });
    const c = JSON.stringify({ tipo: "pagado", ...AVISO });
    const r = await POST(pedir(c, firmar(c)));
    expect(r.status).toBe(404);
    expect(atenderAvisoPedido).toHaveBeenCalledWith({}, { tipo: "pagado", ...AVISO });
  });

  it("aviso sin tipo se toma como pagado", async () => {
    entorno.LULA_TIENDA_WEBHOOK_SECRET = SECRETO;
    const c = JSON.stringify(AVISO);
    expect((await POST(pedir(c, firmar(c)))).status).toBe(200);
    expect(atenderAvisoPedido).toHaveBeenCalledWith({}, { tipo: "pagado", ...AVISO });
  });

  it("despachado pasa la guía al handler", async () => {
    entorno.LULA_TIENDA_WEBHOOK_SECRET = SECRETO;
    const guia = { numero: "240012345678", url: "https://rastreo.co/1", transportadora: "Interrapidísimo" };
    const c = JSON.stringify({ ...AVISO, tipo: "despachado", guia });
    expect((await POST(pedir(c, firmar(c)))).status).toBe(200);
    expect(atenderAvisoPedido).toHaveBeenCalledWith({}, { ...AVISO, tipo: "despachado", guia });
  });

  it("tipo desconocido o guía sin número responde 400", async () => {
    entorno.LULA_TIENDA_WEBHOOK_SECRET = SECRETO;
    const otro = JSON.stringify({ ...AVISO, tipo: "devuelto" });
    expect((await POST(pedir(otro, firmar(otro)))).status).toBe(400);
    const sinNumero = JSON.stringify({ ...AVISO, tipo: "despachado", guia: { numero: "" } });
    expect((await POST(pedir(sinNumero, firmar(sinNumero)))).status).toBe(400);
    expect(atenderAvisoPedido).not.toHaveBeenCalled();
  });
});
