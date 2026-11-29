import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/db/test-db";
import { conversations, orders, organization } from "@/lib/db/schema";
import { type BolsaMedusa, type MedusaStore, tiendaDeOrg } from "./medusa-store";
import { cancelarCobrosVencidos, pedidoActivo, prepararBolsa } from "./cobro";

vi.mock("./medusa-store", async (original) => ({
  ...(await original<typeof import("./medusa-store")>()),
  tiendaDeOrg: vi.fn(),
}));

describe("prepararBolsa", () => {
  it("la bolsa lleva lula_conversacion_url", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await db.insert(conversations).values({
      id: "c1",
      orgId: "o1",
      phone: "+573001234567",
      lastMessageAt: new Date(),
      unreadCount: 0,
      createdAt: new Date(),
    });
    const bolsa: BolsaMedusa = { id: "cart_1", total: 0, shipping_total: 0, email: "a@b.co", items: [], metadata: null };
    const crearBolsa = vi.fn(async () => bolsa);
    vi.mocked(tiendaDeOrg).mockResolvedValue({
      crearBolsa,
      ponerDireccion: vi.fn(async () => bolsa),
      opcionesDeEnvio: vi.fn(async () => [{ clave: "fija", nombre: "Envío local", precio: 8000, dias: null }]),
      linkVivo: vi.fn(async () => null),
    } as unknown as MedusaStore);

    const r = await prepararBolsa(
      { db, orgId: "o1", conversationId: "c1" },
      {
        items: [{ variantId: "var_a", cantidad: 1 }],
        cliente: { nombre: "Laura Gómez", correo: "a@b.co" },
        direccion: { linea1: "Cra 27 # 45-10", ciudad: "Bucaramanga", departamento: "Santander" },
      },
    );

    // En pruebas BETTER_AUTH_URL es http://localhost:3000 y PUBLIC_BASE_URL no está.
    expect(crearBolsa).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          origen: "lula",
          lula_org_id: "o1",
          lula_conversacion_id: "c1",
          lula_pedido_id: r.pedidoId,
          lula_conversacion_url: "http://localhost:3000/inbox/c1",
        },
      }),
    );
  });
});

describe("cancelarCobrosVencidos", () => {
  it("cancela solo los de la tienda vencidos hace más de 48 h", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    const ahora = new Date("2026-12-10T12:00:00.000Z");
    const hace = (h: number) => new Date(ahora.getTime() - h * 3_600_000);
    const base = { orgId: "o1", createdAt: ahora, status: "pendiente" as const };
    await db.insert(orders).values([
      { ...base, id: "vencido49", paymentMethod: "efipay_tienda", linkPagoVenceAt: hace(49) },
      { ...base, id: "vencido47", paymentMethod: "efipay_tienda", linkPagoVenceAt: hace(47) },
      { ...base, id: "otro", paymentMethod: "transferencia", linkPagoVenceAt: hace(49) },
      { ...base, id: "sinVence", paymentMethod: "efipay_tienda", linkPagoVenceAt: null },
    ]);

    expect(await cancelarCobrosVencidos(db, ahora)).toBe(1);

    const estado = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0].status;
    expect(await estado("vencido49")).toBe("cancelado");
    expect(await estado("vencido47")).toBe("pendiente");
    expect(await estado("otro")).toBe("pendiente");
    expect(await estado("sinVence")).toBe("pendiente");
  });
});

describe("cancelarCobrosVencidos con el tablero de por medio", () => {
  it("cancela también los confirmados sin pedido de Medusa y nunca toca uno con pedido o pagado", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    const ahora = new Date("2026-12-10T12:00:00.000Z");
    const vence = new Date(ahora.getTime() - 49 * 3_600_000);
    const base = { orgId: "o1", createdAt: ahora, paymentMethod: "efipay_tienda", linkPagoVenceAt: vence };
    await db.insert(orders).values([
      { ...base, id: "confirmado", status: "confirmado" },
      { ...base, id: "conPedido", status: "pendiente", medusaOrderId: "order_1" },
      { ...base, id: "pagadoTablero", status: "pagado" },
    ]);

    expect(await cancelarCobrosVencidos(db, ahora)).toBe(1);

    const estado = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0].status;
    expect(await estado("confirmado")).toBe("cancelado");
    expect(await estado("conPedido")).toBe("pendiente");
    expect(await estado("pagadoTablero")).toBe("pagado");
  });
});

describe("pedidoActivo", () => {
  it("solo toma pendientes o confirmados sin pedido de Medusa ni despacho", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    await db.insert(conversations).values({
      id: "c1",
      orgId: "o1",
      phone: "+573001234567",
      lastMessageAt: new Date(),
      unreadCount: 0,
      createdAt: new Date(),
    });
    const ctx = { db, orgId: "o1", conversationId: "c1" };
    const base = { orgId: "o1", conversationId: "c1", paymentMethod: "efipay_tienda", medusaCartId: "cart_x" };
    let t = 0;
    const fila = async (id: string, extra: Partial<typeof orders.$inferInsert>) => {
      t += 1;
      await db.insert(orders).values({ ...base, id, status: "pendiente", createdAt: new Date(1_800_000_000_000 + t * 1000), ...extra });
    };

    await fila("pendiente", {});
    expect((await pedidoActivo(ctx))?.id).toBe("pendiente");
    await fila("confirmado", { status: "confirmado" });
    expect((await pedidoActivo(ctx))?.id).toBe("confirmado");
    // Marcados a mano en el tablero: reutilizarlos sería cobrarlos otra vez.
    await fila("pagadoAMano", { status: "pagado" });
    await fila("despachadoAMano", { status: "confirmado", dispatchedAt: new Date() });
    await fila("cancelado", { status: "cancelado" });
    await fila("conPedido", { medusaOrderId: "order_1" });
    expect((await pedidoActivo(ctx))?.id).toBe("confirmado");
  });
});


describe("cancelarCobrosVencidos con pedidos despachados", () => {
  it("no cancela un cobro vencido que ya se despachó", async () => {
    const { db } = makeTestDb();
    await db.insert(organization).values({ id: "o1", name: "o1", slug: "o1", createdAt: new Date() });
    const ahora = new Date("2026-12-10T12:00:00.000Z");
    const vence = new Date(ahora.getTime() - 49 * 3_600_000);
    const base = { orgId: "o1", createdAt: ahora, paymentMethod: "efipay_tienda", linkPagoVenceAt: vence, status: "pendiente" as const };
    await db.insert(orders).values([
      { ...base, id: "despachado", dispatchedAt: ahora },
      { ...base, id: "sinDespachar" },
    ]);
    expect(await cancelarCobrosVencidos(db, ahora)).toBe(1);
    const estado = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0].status;
    expect(await estado("despachado")).toBe("pendiente");
    expect(await estado("sinDespachar")).toBe("cancelado");
  });
});
