import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/db/test-db";
import { conversations, messages, organization, organizationSettings, orders } from "@/lib/db/schema";
import { encrypt } from "@/lib/crypto/encrypt";
import { sendText } from "@/lib/meta/client";
import { ErrorTienda, FallaTienda, type BolsaMedusa, type MedusaStore, tiendaDeOrg } from "@/lib/tienda/medusa-store";
import { textoOpcionesEnvio, textoResumen } from "@/lib/tienda/mensajes";
import { cobrar, huella } from "@/lib/tienda/cobro";
import { opcionesEnvioTienda } from "./opciones-envio-tienda";

vi.mock("@/lib/tienda/medusa-store", async (original) => ({
  ...(await original<typeof import("@/lib/tienda/medusa-store")>()),
  tiendaDeOrg: vi.fn(),
}));
vi.mock("@/lib/meta/client", () => ({ sendText: vi.fn(async () => ({ wamid: "wamid.1" })) }));

const BOLSA: BolsaMedusa = {
  id: "cart_1",
  total: 77700,
  shipping_total: 12000,
  email: "laura@correo.co",
  items: [
    { variant_id: "var_a", title: "Cargador Xiaomi 20W", variant_title: null, quantity: 1, unit_price: 39900 },
    { variant_id: "var_b", title: "Cable USB-C", variant_title: "1 m", quantity: 2, unit_price: 12900 },
  ],
  metadata: null,
};

const OPCIONES = [
  { clave: "fija", nombre: "Envío Bucaramanga", precio: 8000, dias: null },
  { clave: "t:interrapidisimo", nombre: "interrapidisimo", precio: 12000, dias: 2 },
];

const DATOS = {
  items: [
    { variantId: "var_a", cantidad: 1 },
    { variantId: "var_b", cantidad: 2 },
  ],
  cliente: { nombre: "Laura Gómez", correo: "laura@correo.co" },
  direccion: { linea1: "Cra 27 # 45-10", linea2: "Apto 301", ciudad: "Bucaramanga", departamento: "Santander" },
};

const ESCALAR =
  "La tienda tuvo un problema técnico. No le des detalles al cliente: dile que una persona lo va a revisar y llama escalar_a_humano.";

const VENCE = new Date("2026-11-28T20:45:00.000Z"); // 3:45 p. m. en Bogotá
const LINK = { url: "https://pagos.efipay.co/link/abc", vence: VENCE, monto: 77700 };

function fakeStore(): { [K in keyof MedusaStore]: ReturnType<typeof vi.fn> } {
  return {
    crearBolsa: vi.fn(async () => BOLSA),
    cambiarItems: vi.fn(async () => BOLSA),
    ponerDireccion: vi.fn(async () => BOLSA),
    opcionesDeEnvio: vi.fn(async () => OPCIONES),
    aplicarEnvio: vi.fn(async () => BOLSA),
    crearLink: vi.fn(async () => LINK),
    linkVivo: vi.fn(async () => null),
    leerBolsa: vi.fn(async () => BOLSA),
  };
}

async function montar(phone = "+573001234567") {
  const { db } = makeTestDb();
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
  await db.insert(organizationSettings).values({
    orgId: "o1",
    metaPhoneId: "123",
    metaAccessTokenEnc: encrypt("test-token"),
    updatedAt: new Date(),
  });
  await db.insert(conversations).values({
    id: "c1",
    orgId: "o1",
    phone,
    lastMessageAt: new Date(),
    unreadCount: 0,
    createdAt: new Date(),
  });
  const store = fakeStore();
  vi.mocked(tiendaDeOrg).mockResolvedValue(store as unknown as MedusaStore);
  return { db, store, ctx: { db, orgId: "o1", conversationId: "c1" } };
}

describe("opciones_envio_tienda", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T19:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("crea el pedido pendiente con medusaCartId y manda las opciones sin cifras al modelo", async () => {
    const { db, store, ctx } = await montar();
    const r = await opcionesEnvioTienda.run(DATOS, ctx);

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const json = JSON.stringify(r.data);
    expect(json).not.toContain("$");
    for (const precio of ["8000", "12000", "8.000", "12.000"]) expect(json).not.toContain(precio);
    expect(r.data).toEqual({
      opciones: [
        { n: 1, nombre: "Envío Bucaramanga" },
        { n: 2, nombre: "interrapidisimo" },
      ],
      siguiente: "Cuando el cliente elija, llama cobrar_en_tienda con el número de la opción que eligió.",
    });

    expect(vi.mocked(sendText)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendText).mock.calls[0]?.[1]).toMatchObject({ body: textoOpcionesEnvio(OPCIONES) });

    const filas = await db.select().from(orders);
    expect(filas).toHaveLength(1);
    const [pedido] = filas;
    expect(pedido?.status).toBe("pendiente");
    expect(pedido?.paymentMethod).toBe("efipay_tienda");
    expect(pedido?.medusaCartId).toBe("cart_1");
    expect(pedido?.conversationId).toBe("c1");
    expect(JSON.parse(pedido?.shippingAddressJson ?? "{}").huella).toBe(huella(DATOS));

    expect(store.crearBolsa).toHaveBeenCalledWith({
      email: "laura@correo.co",
      items: DATOS.items,
      metadata: {
        origen: "lula",
        lula_org_id: "o1",
        lula_conversacion_id: "c1",
        lula_pedido_id: pedido?.id,
        lula_conversacion_url: "http://localhost:3000/inbox/c1",
      },
    });
    expect(store.ponerDireccion).toHaveBeenCalledWith("cart_1", {
      nombre: "Laura Gómez",
      correo: "laura@correo.co",
      linea1: "Cra 27 # 45-10",
      linea2: "Apto 301",
      ciudad: "Bucaramanga",
      departamento: "Santander",
      celular10: "3001234567",
    });
    expect(store.crearLink).not.toHaveBeenCalled();

    // Queda en la bandeja como mensaje de Lula.
    const salientes = await db.select().from(messages).where(eq(messages.conversationId, "c1"));
    expect(salientes.map((m) => m.body)).toEqual([textoOpcionesEnvio(OPCIONES)]);
  });

  it("con una sola opción cobra de una", async () => {
    const { db, store, ctx } = await montar();
    store.opcionesDeEnvio.mockResolvedValue([OPCIONES[1]]);

    const r = await opcionesEnvioTienda.run(DATOS, ctx);

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const data = r.data as { enviado: boolean; venceA: string };
    expect(data.enviado).toBe(true);
    expect(data.venceA).toBe("3:45 p. m.");
    expect(JSON.stringify(r.data)).not.toContain("$");
    expect(store.aplicarEnvio).toHaveBeenCalledWith("cart_1", "t:interrapidisimo", "Bucaramanga");
    expect(store.crearLink).toHaveBeenCalledWith("cart_1", {
      nombre: "Laura Gómez",
      correo: "laura@correo.co",
      celular: "3001234567",
    });
    expect(vi.mocked(sendText).mock.calls[0]?.[1]).toMatchObject({
      body: textoResumen(BOLSA, "interrapidisimo", LINK),
    });

    const [pedido] = await db.select().from(orders);
    expect(pedido?.totalCop).toBe(77700);
    expect(pedido?.linkPagoUrl).toBe(LINK.url);
    expect(pedido?.linkPagoVenceAt?.getTime()).toBe(Math.floor(VENCE.getTime() / 1000) * 1000);
    expect(JSON.parse(pedido?.shippingQuoteJson ?? "{}")).toEqual({
      opciones: [{ clave: "t:interrapidisimo", nombre: "interrapidisimo" }],
      clave: "t:interrapidisimo",
      nombre: "interrapidisimo",
      precio: 12000,
    });
    expect(JSON.parse(pedido?.itemsJson ?? "[]")).toEqual([
      { variantId: "var_a", nombre: "Cargador Xiaomi 20W", cantidad: 1, precioUnitario: 39900, subtotal: 39900 },
      { variantId: "var_b", nombre: "Cable USB-C · 1 m", cantidad: 2, precioUnitario: 12900, subtotal: 25800 },
    ]);
  });

  it("bolsa cambiada con link vivo no toca Medusa y devuelve la hora", async () => {
    const { db, store, ctx } = await montar();
    await opcionesEnvioTienda.run(DATOS, ctx);
    vi.clearAllMocks();
    store.linkVivo.mockResolvedValue(LINK);

    const otra = { ...DATOS, items: [{ variantId: "var_a", cantidad: 3 }] };
    const r = await opcionesEnvioTienda.run(otra, ctx);

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("hasta las");
    expect(r.error).toContain("3:45 p. m.");
    expect(store.cambiarItems).not.toHaveBeenCalled();
    expect(store.crearBolsa).not.toHaveBeenCalled();
    expect(store.ponerDireccion).not.toHaveBeenCalled();
    expect(store.crearLink).not.toHaveBeenCalled();
    expect(vi.mocked(sendText)).not.toHaveBeenCalled();
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("misma bolsa con link vivo reenvía el resumen sin crear otro cobro", async () => {
    const { store, ctx } = await montar();
    await opcionesEnvioTienda.run(DATOS, ctx);
    vi.clearAllMocks();
    store.linkVivo.mockResolvedValue(LINK);

    // Mismos productos en otro orden y con espacios de más: es la misma bolsa.
    const igual = {
      ...DATOS,
      items: [...DATOS.items].reverse(),
      direccion: { ...DATOS.direccion, ciudad: "  bucaramanga " },
    };
    const r = await opcionesEnvioTienda.run(igual, ctx);

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toMatchObject({ enviado: true, venceA: "3:45 p. m." });
    expect(store.crearLink).not.toHaveBeenCalled();
    expect(store.cambiarItems).not.toHaveBeenCalled();
    expect(vi.mocked(sendText).mock.calls[0]?.[1]).toMatchObject({ body: textoResumen(BOLSA, "Envío", LINK) });
  });

  it("sin link vivo reutiliza la bolsa del pedido pendiente", async () => {
    const { db, store, ctx } = await montar();
    await opcionesEnvioTienda.run(DATOS, ctx);
    vi.clearAllMocks();

    const r = await opcionesEnvioTienda.run({ ...DATOS, items: [{ variantId: "var_a", cantidad: 3 }] }, ctx);

    expect(r.ok).toBe(true);
    expect(store.crearBolsa).not.toHaveBeenCalled();
    expect(store.cambiarItems).toHaveBeenCalledWith("cart_1", [{ variantId: "var_a", cantidad: 3 }]);
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it("al reutilizar la bolsa le pone el correo que dio el cliente ahora", async () => {
    const { store, ctx } = await montar();
    await opcionesEnvioTienda.run(DATOS, ctx);
    vi.clearAllMocks();

    const otroCorreo = { ...DATOS, cliente: { nombre: "Laura Gómez", correo: "laura.nuevo@correo.co" } };
    expect((await opcionesEnvioTienda.run(otroCorreo, ctx)).ok).toBe(true);

    expect(store.crearBolsa).not.toHaveBeenCalled();
    expect(store.ponerDireccion.mock.calls[0]?.[1]).toMatchObject({ correo: "laura.nuevo@correo.co" });
  });

  it("junta variantes repetidas y rechaza cantidades en cero", async () => {
    const { store, ctx } = await montar();
    const parsed = opcionesEnvioTienda.paramsSchema.parse({
      ...DATOS,
      items: [
        { variantId: "var_a", cantidad: 1 },
        { variantId: "var_a", cantidad: 2 },
      ],
    });
    await opcionesEnvioTienda.run(parsed, ctx);
    expect(store.crearBolsa.mock.calls[0]?.[0].items).toEqual([{ variantId: "var_a", cantidad: 3 }]);

    const cero = opcionesEnvioTienda.paramsSchema.safeParse({ ...DATOS, items: [{ variantId: "var_a", cantidad: 0 }] });
    expect(cero.success).toBe(false);
  });

  it("número no colombiano no cobra", async () => {
    const { db, store, ctx } = await montar("+15551234567");
    const r = await opcionesEnvioTienda.run(DATOS, ctx);

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("no es colombiano");
    for (const f of Object.values(store)) expect(f).not.toHaveBeenCalled();
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("si Medusa falla al crear la bolsa no queda pedido a medias", async () => {
    const { db, store, ctx } = await montar();
    store.crearBolsa.mockRejectedValue(new FallaTienda("La tienda respondió 500 en POST /carts."));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const r = await opcionesEnvioTienda.run(DATOS, ctx);

    expect(r.ok).toBe(false);
    if (r.ok) return;
    // El detalle técnico se queda en el log: al modelo solo le llega que escale.
    expect(r.error).toBe(ESCALAR);
    expect(r.error).not.toContain("500");
    expect(log.mock.calls.flat().join(" ")).toContain("La tienda respondió 500 en POST /carts.");
    log.mockRestore();
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("una instrucción para el modelo pasa tal cual", async () => {
    const { ctx, store } = await montar();
    await opcionesEnvioTienda.run(DATOS, ctx);
    store.linkVivo.mockResolvedValue(LINK);
    const r = await opcionesEnvioTienda.run({ ...DATOS, items: [{ variantId: "var_a", cantidad: 3 }] }, ctx);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("link de pago vivo");
  });

  it("ciudad sin envío responde el error para el cliente", async () => {
    const { store, ctx } = await montar();
    store.opcionesDeEnvio.mockResolvedValue(null);

    const r = await opcionesEnvioTienda.run(DATOS, ctx);

    expect(r).toEqual({ ok: false, error: "Todavía no llegamos a esa ciudad." });
    expect(vi.mocked(sendText)).not.toHaveBeenCalled();
  });

  it("un error que no es de la tienda pide escalar", async () => {
    const { store, ctx } = await montar();
    store.crearBolsa.mockRejectedValue(new TypeError("fetch failed"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const r = await opcionesEnvioTienda.run(DATOS, ctx);

    expect(r).toEqual({ ok: false, error: ESCALAR });
    log.mockRestore();
  });

  it("el pago ya cobrado se dice tal cual y no crea nada", async () => {
    const { store, ctx } = await montar();
    await opcionesEnvioTienda.run(DATOS, ctx);
    vi.clearAllMocks();
    const pagado = new ErrorTienda("Tu pago ya llegó, pero el pedido no se alcanzó a cerrar. No pagues otra vez.", true);
    store.linkVivo.mockRejectedValue(pagado);

    const r = await opcionesEnvioTienda.run(DATOS, ctx);

    expect(r).toEqual({ ok: false, error: pagado.message });
    expect(store.cambiarItems).not.toHaveBeenCalled();
    expect(store.crearBolsa).not.toHaveBeenCalled();
    expect(store.crearLink).not.toHaveBeenCalled();
  });
  it("bolsa reutilizada que no alcanzó a quedar lista no se deja cobrar", async () => {
    const { db, store, ctx } = await montar();
    await opcionesEnvioTienda.run(DATOS, ctx);
    vi.clearAllMocks();
    store.opcionesDeEnvio.mockResolvedValue(null);

    const otra = { ...DATOS, direccion: { ...DATOS.direccion, ciudad: "Leticia", departamento: "Amazonas" } };
    const r = await opcionesEnvioTienda.run(otra, ctx);
    expect(r.ok).toBe(false);

    const [pedido] = await db.select().from(orders);
    expect(pedido?.shippingQuoteJson).toBeNull();
    expect(JSON.parse(pedido?.shippingAddressJson ?? "{}").huella).toBeUndefined();

    await expect(cobrar(ctx, pedido?.id ?? "", 1)).rejects.toThrow(
      "Hay que volver a mostrar las opciones de envío: llama opciones_envio_tienda.",
    );
    expect(store.aplicarEnvio).not.toHaveBeenCalled();
    expect(store.crearLink).not.toHaveBeenCalled();
  });

  it("bolsa nueva que falla al poner la dirección no acepta ninguna opción", async () => {
    const { db, store, ctx } = await montar();
    store.ponerDireccion.mockRejectedValue(new ErrorTienda("La tienda respondió 400 en POST /carts/cart_1.", false));

    expect((await opcionesEnvioTienda.run(DATOS, ctx)).ok).toBe(false);
    const [pedido] = await db.select().from(orders);
    expect(pedido?.medusaCartId).toBe("cart_1");

    await expect(cobrar(ctx, pedido?.id ?? "", 2)).rejects.toThrow("llama opciones_envio_tienda");
    expect(store.aplicarEnvio).not.toHaveBeenCalled();
    expect(store.crearLink).not.toHaveBeenCalled();
  });

  it("con el link vencido se puede volver a cobrar con la misma opción", async () => {
    const { store, ctx, db } = await montar();
    store.opcionesDeEnvio.mockResolvedValue([OPCIONES[1]]);
    await opcionesEnvioTienda.run(DATOS, ctx);
    vi.clearAllMocks();
    const [pedido] = await db.select().from(orders);

    await cobrar(ctx, pedido?.id ?? "");

    expect(store.aplicarEnvio).toHaveBeenCalledTimes(1);
    expect(store.crearLink).toHaveBeenCalledTimes(1);
  });

  it("un link vivo en un pedido que el tablero movió (pagado a mano o cancelado) se reenvía, no se crea otra bolsa", async () => {
    for (const status of ["confirmado", "pagado", "nuevo-cancelado"] as const) {
      const { db, store, ctx } = await montar();
      store.opcionesDeEnvio.mockResolvedValue([OPCIONES[1]]);
      await opcionesEnvioTienda.run(DATOS, ctx); // cobra de una: queda link vivo
      await db.update(orders).set({ status: status === "nuevo-cancelado" ? "cancelado" : status });
      vi.clearAllMocks();
      store.linkVivo.mockResolvedValue(LINK);

      const r = await opcionesEnvioTienda.run(DATOS, ctx);

      expect(r.ok, status).toBe(true);
      expect(r.ok && r.data).toMatchObject({ enviado: true, venceA: "3:45 p. m." });
      expect(store.crearBolsa).not.toHaveBeenCalled();
      expect(store.crearLink).not.toHaveBeenCalled();
      expect(await db.select().from(orders)).toHaveLength(1);
      vi.clearAllMocks();
    }
  });

  it("un pedido que ya tiene pedido de Medusa no se reutiliza: la compra nueva va en otra bolsa", async () => {
    const { db, store, ctx } = await montar();
    await opcionesEnvioTienda.run(DATOS, ctx);
    await db.update(orders).set({ medusaOrderId: "order_1", status: "pagado" });
    vi.clearAllMocks();
    store.crearBolsa.mockResolvedValue({ ...BOLSA, id: "cart_2" });

    const r = await opcionesEnvioTienda.run(DATOS, ctx);

    expect(r.ok).toBe(true);
    expect(store.crearBolsa).toHaveBeenCalledTimes(1);
    expect(store.cambiarItems).not.toHaveBeenCalled();
    expect(await db.select().from(orders)).toHaveLength(2);
  });
});

