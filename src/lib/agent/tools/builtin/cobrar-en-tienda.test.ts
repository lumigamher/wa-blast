import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestDb } from "@/lib/db/test-db";
import { asc, eq } from "drizzle-orm";
import { conversations, messages, organization, organizationSettings, orders } from "@/lib/db/schema";
import { toLlmHistory } from "@/lib/agent/context";
import { encrypt } from "@/lib/crypto/encrypt";
import { sendText } from "@/lib/meta/client";
import { ErrorTienda, type BolsaMedusa, type MedusaStore, tiendaDeOrg } from "@/lib/tienda/medusa-store";
import { textoOpcionesEnvio, textoResumen } from "@/lib/tienda/mensajes";
import { opcionesEnvioTienda } from "./opciones-envio-tienda";
import { cobrarEnTienda } from "./cobrar-en-tienda";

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

const VENCE = new Date("2026-11-28T20:45:00.000Z"); // 3:45 p. m. en Bogotá
const LINK = { url: "https://pagos.efipay.co/link/abc", vence: VENCE, monto: 77700 };
const NOTA = "El resumen y el link ya le llegaron al cliente. No repitas cifras ni el link.";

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

async function montar() {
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
    phone: "+573001234567",
    lastMessageAt: new Date(),
    unreadCount: 0,
    createdAt: new Date(),
  });
  const store = fakeStore();
  vi.mocked(tiendaDeOrg).mockResolvedValue(store as unknown as MedusaStore);
  const ctx = { db, orgId: "o1", conversationId: "c1" };
  // Deja el pedido pendiente con las opciones ya mostradas, como tras opciones_envio_tienda.
  const preparar = async () => {
    await opcionesEnvioTienda.run(DATOS, ctx);
    vi.mocked(sendText).mockClear();
    vi.mocked(store.crearLink).mockClear();
    vi.mocked(store.aplicarEnvio).mockClear();
  };
  return { db, store, ctx, preparar };
}

describe("cobrar_en_tienda", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T19:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("aplica el envío, crea el link y guarda las cifras de Medusa", async () => {
    const { db, store, ctx, preparar } = await montar();
    await preparar();

    const r = await cobrarEnTienda.run({ opcion: 2 }, ctx);

    expect(r).toEqual({ ok: true, data: { enviado: true, venceA: "3:45 p. m.", nota: NOTA } });
    expect(JSON.stringify(r)).not.toContain("$");
    expect(store.aplicarEnvio).toHaveBeenCalledWith("cart_1", "t:interrapidisimo", "Bucaramanga");
    expect(store.crearLink).toHaveBeenCalledTimes(1);
    const [pedido] = await db.select().from(orders);
    // El total es el de Medusa, no una suma propia (los ítems suman 65.700).
    expect(pedido?.totalCop).toBe(BOLSA.total);
    expect(pedido?.linkPagoUrl).toBe(LINK.url);
    expect(JSON.parse(pedido?.shippingQuoteJson ?? "{}")).toEqual({
      opciones: OPCIONES.map(({ clave, nombre }) => ({ clave, nombre })),
      clave: "t:interrapidisimo",
      nombre: "interrapidisimo",
      precio: 12000,
    });
    expect(vi.mocked(sendText).mock.calls[0]?.[1]).toMatchObject({
      body: textoResumen(BOLSA, "interrapidisimo", LINK),
    });
  });

  it("llamarla dos veces no crea dos sesiones", async () => {
    const { db, store, ctx, preparar } = await montar();
    await preparar();

    await cobrarEnTienda.run({ opcion: 2 }, ctx);
    store.linkVivo.mockResolvedValue(LINK);
    const r = await cobrarEnTienda.run({ opcion: 2 }, ctx);

    expect(r.ok).toBe(true);
    expect(store.crearLink).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendText)).toHaveBeenCalledTimes(2);
    expect((await db.select().from(orders))[0]?.totalCop).toBe(BOLSA.total);
  });

  it("transportadora que ya no se ofrece devuelve el error para volver a elegir", async () => {
    const { store, ctx, preparar } = await montar();
    await preparar();
    const msg = "Esa transportadora ya no está disponible. Muéstrale las opciones otra vez.";
    store.aplicarEnvio.mockRejectedValue(new ErrorTienda(msg, true));

    const r = await cobrarEnTienda.run({ opcion: 2 }, ctx);

    expect(r).toEqual({ ok: false, error: msg });
    expect(store.crearLink).not.toHaveBeenCalled();
    expect(vi.mocked(sendText)).not.toHaveBeenCalled();
  });

  it("sin pedido pendiente de la tienda responde error", async () => {
    const { store, ctx } = await montar();

    const r = await cobrarEnTienda.run({ opcion: 1 }, ctx);

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("pedido pendiente");
    expect(store.crearLink).not.toHaveBeenCalled();
  });

  it("volver a cobrar con la misma opción después de que venció el link", async () => {
    const { db, store, ctx, preparar } = await montar();
    await preparar();

    expect((await cobrarEnTienda.run({ opcion: 2 }, ctx)).ok).toBe(true);
    // El link venció: linkVivo ya devuelve null. La clave sale del envío guardado.
    store.linkVivo.mockResolvedValue(null);
    const r = await cobrarEnTienda.run({ opcion: 2 }, ctx);

    expect(r).toEqual({ ok: true, data: { enviado: true, venceA: "3:45 p. m.", nota: NOTA } });
    expect(store.crearLink).toHaveBeenCalledTimes(2);
    expect((await db.select().from(orders))[0]?.totalCop).toBe(BOLSA.total);
  });

  it("el número que eligió el cliente alcanza: el turno siguiente solo ve el historial guardado", async () => {
    const { db, store, ctx, preparar } = await montar();
    // Turno N: Lula manda las opciones. Lo único que queda es el mensaje en la bandeja.
    await preparar();
    // Turno N+1: el cliente responde "2".
    await db.insert(messages).values({
      id: "m-in",
      conversationId: "c1",
      orgId: "o1",
      direction: "in",
      type: "text",
      body: "2",
      createdAt: new Date(Date.now() + 60_000),
    });
    const filas = await db
      .select({ direction: messages.direction, body: messages.body })
      .from(messages)
      .where(eq(messages.conversationId, "c1"))
      .orderBy(asc(messages.createdAt));
    const historial = toLlmHistory(filas);
    expect(historial).toEqual([
      { role: "assistant", content: textoOpcionesEnvio(OPCIONES) },
      { role: "user", content: "2" },
    ]);
    // El historial no trae las claves internas: el modelo solo puede pasar el número.
    expect(JSON.stringify(historial)).not.toContain("t:interrapidisimo");

    const r = await cobrarEnTienda.run({ opcion: Number(historial.at(-1)?.content) }, ctx);

    expect(r.ok).toBe(true);
    expect(store.aplicarEnvio).toHaveBeenCalledWith("cart_1", "t:interrapidisimo", "Bucaramanga");
    expect(store.crearLink).toHaveBeenCalledTimes(1);
  });

  it("una opción que no existe devuelve los números válidos y no cobra", async () => {
    const { store, ctx, preparar } = await montar();
    await preparar();

    const r = await cobrarEnTienda.run({ opcion: 3 }, ctx);

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("1 y 2");
    expect(store.aplicarEnvio).not.toHaveBeenCalled();
    expect(store.crearLink).not.toHaveBeenCalled();
  });

  it("sin opción y con varias pide preguntarle al cliente", async () => {
    const { store, ctx, preparar } = await montar();
    await preparar();

    const r = await cobrarEnTienda.run({}, ctx);

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("1 y 2");
    expect(store.crearLink).not.toHaveBeenCalled();
  });

  it("sin opción y con una sola usa esa", async () => {
    const { store, ctx } = await montar();
    store.opcionesDeEnvio.mockResolvedValue([OPCIONES[1]]);
    // Con una sola opción opciones_envio_tienda ya cobra; vence el link y se cobra otra vez sin número.
    await opcionesEnvioTienda.run(DATOS, ctx);
    store.aplicarEnvio.mockClear();

    const r = await cobrarEnTienda.run({}, ctx);

    expect(r.ok).toBe(true);
    expect(store.aplicarEnvio).toHaveBeenCalledWith("cart_1", "t:interrapidisimo", "Bucaramanga");
  });

  it("con link vivo y otra opción reenvía el mismo link y avisa que no cambió", async () => {
    const { store, ctx, preparar } = await montar();
    await preparar();
    await cobrarEnTienda.run({ opcion: 2 }, ctx);
    store.linkVivo.mockResolvedValue(LINK);
    vi.mocked(sendText).mockClear();

    const r = await cobrarEnTienda.run({ opcion: 1 }, ctx);

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const data = r.data as { enviado: boolean; nota: string };
    expect(data.enviado).toBe(true);
    expect(data.nota).toContain("interrapidisimo");
    expect(data.nota).toContain("ya tenía un link");
    expect(store.crearLink).toHaveBeenCalledTimes(1);
    expect(store.aplicarEnvio).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendText).mock.calls[0]?.[1]).toMatchObject({
      body: textoResumen(BOLSA, "interrapidisimo", LINK),
    });
  });

  it("encuentra el pedido aunque el tablero lo haya pasado a confirmado", async () => {
    const { db, store, ctx, preparar } = await montar();
    await preparar();
    await db.update(orders).set({ status: "confirmado" });

    const r = await cobrarEnTienda.run({ opcion: 2 }, ctx);

    expect(r.ok).toBe(true);
    expect(store.crearLink).toHaveBeenCalledTimes(1);
  });

  it("no cobra sobre un pedido que ya tiene pedido de Medusa ni sobre uno cancelado", async () => {
    const { db, store, ctx, preparar } = await montar();
    await preparar();
    await db.update(orders).set({ medusaOrderId: "order_1", status: "pagado" });
    expect((await cobrarEnTienda.run({ opcion: 2 }, ctx)).ok).toBe(false);
    await db.update(orders).set({ medusaOrderId: null, status: "cancelado" });
    expect((await cobrarEnTienda.run({ opcion: 2 }, ctx)).ok).toBe(false);
    expect(store.crearLink).not.toHaveBeenCalled();
  });

  it("si otro pedido de la conversación (cancelado en el tablero) tiene link vivo, reenvía ese y no cobra", async () => {
    const { db, store, ctx, preparar } = await montar();
    await preparar();
    await cobrarEnTienda.run({ opcion: 2 }, ctx);
    const [viejo] = await db.select().from(orders);
    await db.update(orders).set({ status: "cancelado" });
    // Un pedido nuevo con su propia bolsa, sin link todavía.
    await db.insert(orders).values({
      id: "nuevo",
      orgId: "o1",
      conversationId: "c1",
      medusaCartId: "cart_2",
      status: "pendiente",
      paymentMethod: "efipay_tienda",
      totalCop: 0,
      shippingAddressJson: viejo?.shippingAddressJson ?? null,
      shippingQuoteJson: JSON.stringify({ opciones: OPCIONES.map(({ clave, nombre }) => ({ clave, nombre })) }),
      createdAt: new Date(Date.now() + 1000),
    });
    store.linkVivo.mockImplementation(async (cartId: string) => (cartId === "cart_1" ? LINK : null));
    store.crearLink.mockClear();
    store.aplicarEnvio.mockClear();

    const r = await cobrarEnTienda.run({ opcion: 1 }, ctx);

    expect(r.ok).toBe(true);
    expect(r.ok && (r.data as { nota: string }).nota).toContain("ya tenía un link");
    expect(store.aplicarEnvio).not.toHaveBeenCalled();
    expect(store.crearLink).not.toHaveBeenCalled();
  });

  it("opcion vacía o null cuenta como sin número, no como opción 0", async () => {
    const { store, ctx, preparar } = await montar();
    await preparar();
    for (const opcion of ["", null, "  "]) {
      const r = await cobrarEnTienda.run({ opcion }, ctx);
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error).toContain("Falta el número");
      expect(r.error).not.toContain("opción 0");
    }
    expect(await cobrarEnTienda.run({ opcion: "2" }, ctx)).toMatchObject({ ok: true });
    expect(store.aplicarEnvio).toHaveBeenCalledWith("cart_1", "t:interrapidisimo", "Bucaramanga");
  });
});

