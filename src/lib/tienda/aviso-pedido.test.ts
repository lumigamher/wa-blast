import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/db/test-db";
import {
  conversationNotes,
  conversations,
  messages,
  organization,
  organizationSettings,
  orders,
} from "@/lib/db/schema";
import { encrypt } from "@/lib/crypto/encrypt";
import { sendTemplate, sendText } from "@/lib/meta/client";
import { textoDespachado, textoPagoRecibido } from "./mensajes";
import { atenderAvisoPedido, type AvisoPedido, firmaValida } from "./aviso-pedido";

vi.mock("@/lib/meta/client", () => ({
  sendText: vi.fn(async () => ({ wamid: "wamid.texto" })),
  sendTemplate: vi.fn(async () => ({ wamid: "wamid.plantilla" })),
}));

const AHORA = new Date("2026-11-28T19:00:00.000Z");
const HORA = 60 * 60 * 1000;

const AVISO: AvisoPedido = {
  tipo: "pagado",
  orderId: "order_1",
  displayId: 1234,
  cartId: "cart_1",
  total: 77700,
  metadata: { origen: "lula", lula_org_id: "o1", lula_conversacion_id: "c1", lula_pedido_id: "p1" },
};

async function montar(ultimoEntrante: Date) {
  const { db } = makeTestDb();
  await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: AHORA });
  await db.insert(organizationSettings).values({
    orgId: "o1",
    metaPhoneId: "123",
    metaAccessTokenEnc: encrypt("test-token"),
    updatedAt: AHORA,
  });
  await db.insert(conversations).values({
    id: "c1",
    orgId: "o1",
    phone: "+573001234567",
    lastMessageAt: ultimoEntrante,
    unreadCount: 0,
    createdAt: ultimoEntrante,
  });
  await db.insert(messages).values({
    id: "m1",
    conversationId: "c1",
    orgId: "o1",
    direction: "in",
    type: "text",
    body: "Ya pagué",
    createdAt: ultimoEntrante,
  });
  await db.insert(orders).values({
    id: "p1",
    orgId: "o1",
    conversationId: "c1",
    totalCop: 77700,
    status: "pendiente",
    paymentMethod: "efipay_tienda",
    shippingAddressJson: JSON.stringify({
      linea1: "Cra 27 # 45-10",
      ciudad: "Bucaramanga",
      departamento: "Santander",
      nombre: "Laura Gómez",
      correo: "laura@correo.co",
    }),
    medusaCartId: "cart_1",
    createdAt: AHORA,
  });
  return db;
}

const pedido = async (db: Awaited<ReturnType<typeof montar>>) =>
  (await db.select().from(orders).where(eq(orders.id, "p1")))[0];
const notas = async (db: Awaited<ReturnType<typeof montar>>) =>
  (await db.select().from(conversationNotes)).map((n) => n.body);

describe("atenderAvisoPedido", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AHORA);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("marca pagado con el link del admin y confirma por texto dentro de 24h", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    const r = await atenderAvisoPedido(db, AVISO);
    expect(r).toEqual({ status: 200 });
    const p = await pedido(db);
    expect(p.status).toBe("pagado");
    expect(p.medusaOrderId).toBe("order_1");
    expect(p.medusaDisplayId).toBe(1234);
    expect(p.medusaOrderUrl).toBe("https://admin.luladev.com/app/orders/order_1");
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendText).mock.calls[0][1]).toMatchObject({
      to: { phone: "+573001234567" },
      body: textoPagoRecibido("Laura", 77700, 1234),
    });
    expect(sendTemplate).not.toHaveBeenCalled();
    const salientes = await db.select().from(messages).where(eq(messages.direction, "out"));
    expect(salientes).toHaveLength(1);
    expect(salientes[0].body).toBe(textoPagoRecibido("Laura", 77700, 1234));
    expect(await notas(db)).toEqual([]);
  });

  it("aviso repetido no confirma dos veces", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    const a = await atenderAvisoPedido(db, AVISO);
    const b = await atenderAvisoPedido(db, AVISO);
    expect(a).toEqual({ status: 200 });
    expect(b).toEqual({ status: 200 });
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("cartId distinto responde 404 y no toca el pedido", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    const r = await atenderAvisoPedido(db, { ...AVISO, cartId: "cart_otro" });
    expect(r).toEqual({ status: 404 });
    const p = await pedido(db);
    expect(p.status).toBe("pendiente");
    expect(p.medusaOrderId).toBeNull();
    expect(sendText).not.toHaveBeenCalled();
  });

  it("sin lula_pedido_id responde 404", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    const r = await atenderAvisoPedido(db, { ...AVISO, metadata: { origen: "lula" } });
    expect(r).toEqual({ status: 404 });
    expect((await pedido(db)).status).toBe("pendiente");
  });

  it("fuera de 24h usa la plantilla pedido_pagado", async () => {
    const db = await montar(new Date(AHORA.getTime() - 30 * HORA));
    const r = await atenderAvisoPedido(db, AVISO);
    expect(r).toEqual({ status: 200 });
    expect(sendText).not.toHaveBeenCalled();
    expect(sendTemplate).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendTemplate).mock.calls[0][1]).toEqual({
      to: { phone: "+573001234567", bsuid: null },
      templateName: "pedido_pagado",
      language: "es",
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: "Laura" },
            { type: "text", text: "$77.700" },
            { type: "text", text: "1234" },
          ],
        },
      ],
    });
    const salientes = await db.select().from(messages).where(eq(messages.direction, "out"));
    expect(salientes).toHaveLength(1);
    expect(salientes[0].type).toBe("template");
    expect(salientes[0].status).toBe("sent");
  });

  it("plantilla rechazada deja nota y sigue en 200", async () => {
    vi.mocked(sendTemplate).mockResolvedValueOnce({
      error: { code: 132001, message: "Template does not exist", type: "unknown" },
    });
    const db = await montar(new Date(AHORA.getTime() - 30 * HORA));
    const r = await atenderAvisoPedido(db, AVISO);
    expect(r).toEqual({ status: 200 });
    expect((await pedido(db)).status).toBe("pagado");
    expect(await notas(db)).toEqual(["No se pudo confirmar por WhatsApp: el correo de Medusa ya le llegó"]);
    const salientes = await db.select().from(messages).where(eq(messages.direction, "out"));
    expect(salientes[0].status).toBe("failed");
  });

  it("un error al confirmar no cambia el 200", async () => {
    vi.mocked(sendText).mockRejectedValueOnce(new Error("red caída"));
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    const r = await atenderAvisoPedido(db, AVISO);
    expect(r).toEqual({ status: 200 });
    expect((await pedido(db)).status).toBe("pagado");
  });

  it("total distinto deja nota pero marca pagado", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    const r = await atenderAvisoPedido(db, { ...AVISO, total: 80000 });
    expect(r).toEqual({ status: 200 });
    expect((await pedido(db)).status).toBe("pagado");
    expect(await notas(db)).toEqual(["Medusa cobró $80.000 y Lula tenía $77.700"]);
    expect(vi.mocked(sendText).mock.calls[0][1]).toMatchObject({
      body: textoPagoRecibido("Laura", 80000, 1234),
    });
  });
});

const GUIA = { numero: "240012345678", url: null, transportadora: "Interrapidísimo" };
const DESPACHADO: AvisoPedido = { ...AVISO, tipo: "despachado", guia: GUIA };
const CANCELADO: AvisoPedido = { ...AVISO, tipo: "cancelado" };

/** El pedido ya quedó pagado con el aviso de Medusa, y el envío elegido guardado. */
async function montarPagado(ultimoEntrante: Date) {
  const db = await montar(ultimoEntrante);
  await db
    .update(orders)
    .set({
      status: "pagado",
      medusaOrderId: "order_1",
      medusaDisplayId: 1234,
      shippingQuoteJson: JSON.stringify({ clave: "t:interrapidisimo", nombre: "Interrapidísimo", precio: 12000 }),
    })
    .where(eq(orders.id, "p1"));
  return db;
}

describe("atenderAvisoPedido: cancelado y despachado", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AHORA);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("cancelado pasa el pedido a cancelado con nota y no escribe al cliente", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    const r = await atenderAvisoPedido(db, CANCELADO);
    expect(r).toEqual({ status: 200 });
    expect((await pedido(db)).status).toBe("cancelado");
    expect(await notas(db)).toEqual(["Medusa canceló el pedido #1234. Al cliente no se le escribió: eso lo hace una persona."]);
    expect(sendText).not.toHaveBeenCalled();
    expect(sendTemplate).not.toHaveBeenCalled();
    expect(await db.select().from(messages).where(eq(messages.direction, "out"))).toHaveLength(0);
  });

  it("cancelado también cancela un pedido que el tablero pasó a confirmado", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    await db.update(orders).set({ status: "confirmado" }).where(eq(orders.id, "p1"));
    await atenderAvisoPedido(db, CANCELADO);
    expect((await pedido(db)).status).toBe("cancelado");
    expect(await notas(db)).toHaveLength(1);
  });

  it("cancelado repetido deja una sola nota", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    await atenderAvisoPedido(db, CANCELADO);
    expect(await atenderAvisoPedido(db, CANCELADO)).toEqual({ status: 200 });
    expect(await notas(db)).toHaveLength(1);
  });

  it("un pagado que llega después de la cancelación de Medusa no revive el pedido", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    await atenderAvisoPedido(db, CANCELADO);
    vi.clearAllMocks();
    expect(await atenderAvisoPedido(db, AVISO)).toEqual({ status: 200 });
    expect((await pedido(db)).status).toBe("cancelado");
    expect(sendText).not.toHaveBeenCalled();
  });

  it("cancelado con cartId distinto responde 404", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    expect(await atenderAvisoPedido(db, { ...CANCELADO, cartId: "cart_otro" })).toEqual({ status: 404 });
    expect((await pedido(db)).status).toBe("pagado");
  });

  it("despachado guarda dispatchedAt y la guía y avisa al cliente", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    const r = await atenderAvisoPedido(db, DESPACHADO);
    expect(r).toEqual({ status: 200 });
    const p = await pedido(db);
    expect(p.status).toBe("pagado");
    expect(p.dispatchedAt?.getTime()).toBe(AHORA.getTime());
    expect(JSON.parse(p.shippingQuoteJson ?? "{}")).toEqual({
      clave: "t:interrapidisimo",
      nombre: "Interrapidísimo",
      precio: 12000,
      guia: GUIA,
    });
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendText).mock.calls[0][1]).toMatchObject({
      to: { phone: "+573001234567" },
      body: textoDespachado(1234, GUIA),
    });
    expect(sendTemplate).not.toHaveBeenCalled();
    const salientes = await db.select().from(messages).where(eq(messages.direction, "out"));
    expect(salientes.map((m) => m.body)).toEqual([textoDespachado(1234, GUIA)]);
    expect(await notas(db)).toEqual([]);
  });

  it("despachado repetido no avisa dos veces", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });
    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(await db.select().from(messages).where(eq(messages.direction, "out"))).toHaveLength(1);
  });

  it("despachado fuera de 24h usa la plantilla pedido_despachado", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 30 * HORA));
    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });
    expect(sendText).not.toHaveBeenCalled();
    expect(vi.mocked(sendTemplate).mock.calls[0][1]).toEqual({
      to: { phone: "+573001234567", bsuid: null },
      templateName: "pedido_despachado",
      language: "es",
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: "Laura" },
            { type: "text", text: "1234" },
            { type: "text", text: "240012345678" },
          ],
        },
      ],
    });
    const salientes = await db.select().from(messages).where(eq(messages.direction, "out"));
    expect(salientes.map((m) => m.body)).toEqual(["Hola Laura, tu pedido en luladev #1234 ya salió con la guía 240012345678. Si tienes alguna duda, responde este mensaje."]);
  });

  it("despachado con la plantilla rechazada deja nota con la guía", async () => {
    vi.mocked(sendTemplate).mockResolvedValueOnce({
      error: { code: 132001, message: "Template does not exist", type: "unknown" },
    });
    const db = await montarPagado(new Date(AHORA.getTime() - 30 * HORA));
    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });
    expect((await pedido(db)).dispatchedAt).not.toBeNull();
    expect(await notas(db)).toEqual(["No se pudo avisar del despacho por WhatsApp. Guía: 240012345678 (Interrapidísimo)"]);
  });

  it("despachado a mano en Lula y luego Medusa con guía: guarda la guía y avisa una vez", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    const aMano = new Date(AHORA.getTime() - HORA);
    await db.update(orders).set({ dispatchedAt: aMano }).where(eq(orders.id, "p1"));

    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });
    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });

    const p = await pedido(db);
    expect(p.dispatchedAt?.getTime()).toBe(aMano.getTime());
    expect(JSON.parse(p.shippingQuoteJson ?? "{}").guia).toEqual(GUIA);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendText).mock.calls[0][1]).toMatchObject({ body: textoDespachado(1234, GUIA) });
    expect(await db.select().from(messages).where(eq(messages.direction, "out"))).toHaveLength(1);
  });

  it("dos despachados a la vez avisan una sola vez", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    const r = await Promise.all([atenderAvisoPedido(db, DESPACHADO), atenderAvisoPedido(db, DESPACHADO)]);
    expect(r).toEqual([{ status: 200 }, { status: 200 }]);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(await db.select().from(messages).where(eq(messages.direction, "out"))).toHaveLength(1);
  });

  it("sin guía sobre un pedido ya despachado no hace nada, y la guía que llega después sí se guarda y avisa", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    const aMano = new Date(AHORA.getTime() - HORA);
    await db.update(orders).set({ dispatchedAt: aMano }).where(eq(orders.id, "p1"));

    expect(await atenderAvisoPedido(db, { ...DESPACHADO, guia: undefined })).toEqual({ status: 200 });
    expect((await pedido(db)).dispatchedAt?.getTime()).toBe(aMano.getTime());
    expect(await notas(db)).toEqual([]);
    expect(sendText).not.toHaveBeenCalled();

    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });
    expect(JSON.parse((await pedido(db)).shippingQuoteJson ?? "{}").guia).toEqual(GUIA);
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("despachado sin guía y luego con guía: la guía se guarda y avisa una vez", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    await atenderAvisoPedido(db, { ...DESPACHADO, guia: undefined });
    const primera = (await pedido(db)).dispatchedAt?.getTime();
    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });
    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });
    const p = await pedido(db);
    expect(p.dispatchedAt?.getTime()).toBe(primera);
    expect(JSON.parse(p.shippingQuoteJson ?? "{}").guia).toEqual(GUIA);
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("shippingQuoteJson dañado no impide guardar la guía", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    await db.update(orders).set({ shippingQuoteJson: "{roto" }).where(eq(orders.id, "p1"));
    expect(await atenderAvisoPedido(db, DESPACHADO)).toEqual({ status: 200 });
    expect(JSON.parse((await pedido(db)).shippingQuoteJson ?? "{}")).toEqual({ guia: GUIA });
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("despachado sin guía marca el despacho, deja nota y no escribe al cliente", async () => {
    const db = await montarPagado(new Date(AHORA.getTime() - 2 * HORA));
    expect(await atenderAvisoPedido(db, { ...DESPACHADO, guia: undefined })).toEqual({ status: 200 });
    expect((await pedido(db)).dispatchedAt).not.toBeNull();
    expect(sendText).not.toHaveBeenCalled();
    expect(await notas(db)).toEqual(["Medusa marcó el pedido #1234 como despachado sin número de guía: al cliente no se le avisó."]);
  });
});

describe("firmaValida", () => {
  const SECRETO = "s".repeat(32);
  const cuerpo = JSON.stringify(AVISO);
  const firma = createHmac("sha256", SECRETO).update(cuerpo).digest("hex");

  it("firma mala no pasa firmaValida", () => {
    expect(firmaValida(cuerpo, "a".repeat(64), SECRETO)).toBe(false);
    expect(firmaValida(cuerpo, null, SECRETO)).toBe(false);
    expect(firmaValida(cuerpo, "corta", SECRETO)).toBe(false);
    expect(firmaValida(`${cuerpo} `, firma, SECRETO)).toBe(false);
  });

  it("firma correcta pasa", () => {
    expect(firmaValida(cuerpo, firma, SECRETO)).toBe(true);
  });
});

describe("atenderAvisoPedido: estados que no se pisan", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AHORA);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  const CANCELADO: AvisoPedido = { ...AVISO, tipo: "cancelado" };

  it("cancelado sobre un pedido despachado: no cambia el estado y deja nota una sola vez", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    await db.update(orders).set({ status: "pagado", dispatchedAt: AHORA, medusaOrderId: "order_1" }).where(eq(orders.id, "p1"));
    await atenderAvisoPedido(db, CANCELADO);
    await atenderAvisoPedido(db, CANCELADO);
    const p = await pedido(db);
    expect(p.status).toBe("pagado");
    expect(await notas(db)).toEqual(["La tienda canceló un pedido que ya está despachado; revísalo"]);
  });

  it("cancelado sobre un pedido sin despachar sigue cancelando", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    await atenderAvisoPedido(db, CANCELADO);
    expect((await pedido(db)).status).toBe("cancelado");
  });

  it("pagado sobre un pedido cancelado a mano: se reactiva con nota", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    await db.update(orders).set({ status: "cancelado" }).where(eq(orders.id, "p1"));
    await atenderAvisoPedido(db, AVISO);
    expect((await pedido(db)).status).toBe("pagado");
    expect(await notas(db)).toContain("Pedido reactivado porque el cliente pagó después de la cancelación");
  });

  it("pagado repetido no reenvía 'Recibimos tu pago' aunque el estado se haya movido", async () => {
    const db = await montar(new Date(AHORA.getTime() - 2 * HORA));
    await atenderAvisoPedido(db, AVISO);
    await atenderAvisoPedido(db, AVISO);
    await atenderAvisoPedido(db, AVISO);
    expect(sendText).toHaveBeenCalledTimes(1);
  });
});
