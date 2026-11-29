import { describe, expect, it } from "vitest";
import { ErrorTienda, FallaTienda, makeMedusaStore } from "./medusa-store";

type Llamada = { metodo: string; url: string; headers: Record<string, string>; body: unknown };
type Ruta = (l: Llamada) => { status?: number; json?: unknown } | undefined;

function falso(rutas: Ruta) {
  const llamadas: Llamada[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const l: Llamada = {
      metodo: init?.method ?? "GET",
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    llamadas.push(l);
    const r = rutas(l) ?? { status: 404, json: {} };
    const status = r.status ?? 200;
    return new Response(JSON.stringify(r.json ?? {}), { status });
  }) as unknown as typeof fetch;
  return { llamadas, fetchImpl };
}

const cfg = { backendUrl: "https://tienda.test/", publishableKey: "pk_1", regionId: "reg_1" };
const cart = (extra: Record<string, unknown> = {}) => ({
  id: "cart_1", total: 0, shipping_total: 0, email: null, items: [], metadata: null, ...extra,
});

describe("crearBolsa", () => {
  it("manda region, email, items y metadata", async () => {
    const { llamadas, fetchImpl } = falso((l) =>
      l.metodo === "POST" && l.url.endsWith("/store/carts") ? { json: { cart: cart() } } : undefined,
    );
    const s = makeMedusaStore(cfg, fetchImpl);
    await s.crearBolsa({ email: "a@b.co", items: [{ variantId: "v1", cantidad: 2 }], metadata: { origen: "lula" } });
    expect(llamadas[0]?.url).toBe("https://tienda.test/store/carts");
    expect(llamadas[0]?.headers["x-publishable-api-key"]).toBe("pk_1");
    expect(llamadas[0]?.body).toEqual({
      region_id: "reg_1",
      email: "a@b.co",
      items: [{ variant_id: "v1", quantity: 2 }],
      metadata: { origen: "lula" },
    });
  });
});

const opcion = (id: string, codigo: string, precio: number | null, extra: Record<string, unknown> = {}) => ({
  id, name: id, shipping_profile_id: "sp1", type: { code: codigo },
  calculated_price: precio === null ? null : { calculated_amount: precio }, ...extra,
});

function rutasEnvio(transportadoras: () => { status?: number; json?: unknown }): Ruta {
  return (l) => {
    if (l.url.includes("/store/shipping-options"))
      return {
        json: {
          shipping_options: [
            opcion("so_local", "ciudad", 8000, {
              service_zone: { fulfillment_set: { location: { address: { city: "Bogotá" } } } },
            }),
            opcion("so_pais", "pais", 20000),
            opcion("so_t", "transportadora", null),
          ],
        },
      };
    if (l.url.endsWith("/perfiles")) return { json: { perfiles: ["sp1"] } };
    if (l.url.includes("/transportadoras")) return transportadoras();
    return undefined;
  };
}

describe("opcionesDeEnvio", () => {
  it("ordena de barata a cara y agrega la local", async () => {
    const { fetchImpl } = falso(
      rutasEnvio(() => ({
        json: {
          opciones: [
            { transportadora: "Servientrega", precio: 14000, dias: 3 },
            { transportadora: "Interrapidísimo", precio: 12000, dias: 2 },
          ],
        },
      })),
    );
    const r = await makeMedusaStore(cfg, fetchImpl).opcionesDeEnvio("cart_1", "Bogotá", "Cundinamarca");
    expect(r?.map((o) => [o.clave, o.precio])).toEqual([
      ["fija", 8000],
      ["t:Interrapidísimo", 12000],
      ["t:Servientrega", 14000],
    ]);
  });

  it("sin Envia devuelve solo la fija", async () => {
    const { fetchImpl } = falso(rutasEnvio(() => ({ status: 500 })));
    const r = await makeMedusaStore(cfg, fetchImpl).opcionesDeEnvio("cart_1", "Bogotá", "Cundinamarca");
    expect(r?.map((o) => o.clave)).toEqual(["fija"]);
  });
});

describe("aplicarEnvio", () => {
  it("con transportadora que ya no aparece lanza ErrorTienda paraCliente", async () => {
    const { fetchImpl } = falso((l) => {
      if (l.url.includes("/store/shipping-options")) return { json: { shipping_options: [opcion("so_pais", "pais", 20000)] } };
      if (l.url.endsWith("/perfiles")) return { json: { perfiles: ["sp1"] } };
      if (l.url.includes("payment_sessions")) return { json: { cart: {} } };
      return undefined;
    });
    const err = await makeMedusaStore(cfg, fetchImpl).aplicarEnvio("cart_1", "t:Servientrega", "Medellín").catch((e) => e);
    expect(err).toBeInstanceOf(ErrorTienda);
    expect(err.paraCliente).toBe(true);
  });

  it("transportadora vigente manda option_id y data", async () => {
    const { llamadas, fetchImpl } = falso((l) => {
      if (l.url.includes("/store/shipping-options")) return { json: { shipping_options: [opcion("so_t", "transportadora", null)] } };
      if (l.url.endsWith("/perfiles")) return { json: { perfiles: ["sp1"] } };
      if (l.url.endsWith("/shipping-methods")) return { json: { cart: cart({ shipping_total: 14000 }) } };
      if (l.url.includes("payment_sessions")) return { json: { cart: {} } };
      return undefined;
    });
    const b = await makeMedusaStore(cfg, fetchImpl).aplicarEnvio("cart_1", "t:Servientrega", "Medellín");
    expect(b.shipping_total).toBe(14000);
    expect(llamadas.find((l) => l.url.endsWith("/shipping-methods"))?.body).toEqual({
      option_id: "so_t",
      data: { transportadora: "Servientrega" },
    });
  });
});

const futuro = () => new Date(Date.now() + 3600_000).toISOString();
const sesion = (o: Record<string, unknown>) => ({
  provider_id: "pp_efipay_efipay", status: "pending", amount: 77700, data: { url: "https://pay/x", vence: futuro() }, ...o,
});

describe("linkVivo", () => {
  it("ignora sesiones vencidas o de otro proveedor", async () => {
    const mk = (sesiones: unknown[]) =>
      makeMedusaStore(
        cfg,
        falso(() => ({ json: { cart: { payment_collection: { payment_sessions: sesiones } } } })).fetchImpl,
      ).linkVivo("cart_1");
    expect(await mk([sesion({ data: { url: "u", vence: new Date(Date.now() - 1000).toISOString() } })])).toBeNull();
    expect(await mk([sesion({ provider_id: "pp_system_default" })])).toBeNull();
    expect(await mk([sesion({ status: "canceled" })])).toBeNull();
    const vivo = await mk([sesion({})]);
    expect(vivo?.url).toBe("https://pay/x");
    expect(vivo?.monto).toBe(77700);
  });
});

describe("sesión ya cobrada", () => {
  const conSesion = (o: Record<string, unknown>) =>
    falso(() => ({ json: { cart: { payment_collection: { payment_sessions: [sesion(o)] } } } }));
  const vencida = { data: { url: "u", vence: new Date(Date.now() - 1000).toISOString() } };

  it("linkVivo con sesión efipay authorized vencida lanza ErrorTienda paraCliente", async () => {
    const err = await makeMedusaStore(cfg, conSesion({ status: "authorized", ...vencida }).fetchImpl)
      .linkVivo("cart_1")
      .catch((e) => e);
    expect(err).toBeInstanceOf(ErrorTienda);
    expect(err.paraCliente).toBe(true);
    expect(err.message).toContain("No pagues otra vez");
  });

  it("crearLink no abre otro cobro si hay una sesión captured", async () => {
    const { llamadas, fetchImpl } = conSesion({ status: "captured", ...vencida });
    const err = await makeMedusaStore(cfg, fetchImpl)
      .crearLink("cart_1", { nombre: "L", correo: "l@x.co", celular: "3001234567" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ErrorTienda);
    // Intenta cerrar la bolsa, pero no abre otra sesión de pago.
    expect(llamadas.some((l) => l.url.includes("/payment-collections"))).toBe(false);
  });
});

describe("crearLink", () => {
  it("devuelve url, vence y monto de la sesión efipay", async () => {
    const vence = futuro();
    const { llamadas, fetchImpl } = falso((l) => {
      if (l.metodo === "GET" && l.url.includes("/store/carts/cart_1")) return { json: { cart: {} } };
      if (l.url.endsWith("/store/payment-collections")) return { json: { payment_collection: { id: "pc_1" } } };
      if (l.url.endsWith("/payment-collections/pc_1/payment-sessions"))
        return { json: { payment_collection: { payment_sessions: [sesion({ data: { url: "https://pay/y", vence } })] } } };
      return undefined;
    });
    const r = await makeMedusaStore(cfg, fetchImpl).crearLink("cart_1", { nombre: "Laura", correo: "l@x.co", celular: "3001234567" });
    expect(r.url).toBe("https://pay/y");
    expect(r.vence.toISOString()).toBe(vence);
    expect(r.monto).toBe(77700);
    const posts = llamadas.filter((l) => l.metodo === "POST");
    expect(posts[0]?.body).toEqual({ cart_id: "cart_1" });
    expect(posts[1]?.body).toEqual({
      provider_id: "pp_efipay_efipay",
      data: { cart_id: "cart_1", cliente: { nombre: "Laura", correo: "l@x.co", celular: "3001234567" } },
    });
  });
});

describe("ponerDireccion", () => {
  it("parte el nombre y pone la misma dirección de envío y facturación", async () => {
    const { llamadas, fetchImpl } = falso(() => ({ json: { cart: cart() } }));
    await makeMedusaStore(cfg, fetchImpl).ponerDireccion("cart_1", {
      nombre: "Laura Gómez Ruiz", correo: "laura@correo.co", linea1: "Calle 1", ciudad: "Bogotá", departamento: "Cundinamarca", celular10: "3001234567",
    });
    const b = llamadas.find((l) => l.metodo === "POST")?.body as { email: string; shipping_address: Record<string, unknown>; billing_address: unknown };
    // El correo va en cada actualización: en una bolsa reutilizada, el de Medusa sería el del cliente anterior.
    expect(b.email).toBe("laura@correo.co");
    expect(b.shipping_address).toMatchObject({ first_name: "Laura", last_name: "Gómez Ruiz", country_code: "co", phone: "+573001234567", address_1: "Calle 1" });
    expect(b.billing_address).toEqual(b.shipping_address);
  });
});

describe("antes de tocar una bolsa con cobro de Efipay", () => {
  const dir = { nombre: "Laura Gómez", correo: "l@x.co", linea1: "Calle 1", ciudad: "Bogotá", departamento: "Cundinamarca", celular10: "3001234567" };
  const conCierre = (cierre: { status?: number; json?: unknown }, sesiones: unknown[] = [sesion({})]) =>
    falso((l) => {
      if (l.url.endsWith("/complete")) return cierre;
      if (l.metodo === "GET" && l.url.includes("payment_sessions"))
        return { json: { cart: { payment_collection: { payment_sessions: sesiones } } } };
      if (l.metodo === "GET" && l.url.endsWith("/carts/cart_1")) return { json: { cart: cart({ items: [{ id: "li_1", variant_id: "v1", quantity: 1 }] }) } };
      if (l.url.includes("/line-items")) return { json: {} };
      if (l.metodo === "POST" && l.url.endsWith("/carts/cart_1")) return { json: { cart: cart() } };
      if (l.url.includes("/store/shipping-options")) return { json: { shipping_options: [opcion("so_pais", "pais", 20000)] } };
      if (l.url.endsWith("/perfiles")) return { json: { perfiles: ["sp1"] } };
      if (l.url.endsWith("/shipping-methods")) return { json: { cart: cart() } };
      return undefined;
    });
  const pagada = { json: { type: "order", order: { id: "order_1" } } };
  const noPaso = { json: { type: "cart", cart: cart(), error: { message: "Payment authorization failed" } } };

  it("si al cerrarla sale el pedido, cambiarItems frena con el aviso de pago ya llegado", async () => {
    const { llamadas, fetchImpl } = conCierre(pagada);
    const err = await makeMedusaStore(cfg, fetchImpl).cambiarItems("cart_1", [{ variantId: "v1", cantidad: 3 }]).catch((e) => e);
    expect(err).toBeInstanceOf(ErrorTienda);
    expect(err.paraCliente).toBe(true);
    expect(err.message).toBe(
      "Tu pago ya llegó, pero el pedido no se alcanzó a cerrar. No pagues otra vez: lo estamos revisando y te escribimos.",
    );
    expect(llamadas.some((l) => l.url.includes("/line-items"))).toBe(false);
  });

  it("si al cerrarla vuelve la bolsa (pago no autorizado), ponerDireccion sigue", async () => {
    const { llamadas, fetchImpl } = conCierre(noPaso);
    await makeMedusaStore(cfg, fetchImpl).ponerDireccion("cart_1", dir);
    const i = llamadas.findIndex((l) => l.url.endsWith("/complete"));
    const j = llamadas.findIndex((l) => l.metodo === "POST" && l.url.endsWith("/carts/cart_1"));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(j).toBeGreaterThan(i);
  });

  it("un rechazo 4xx al cerrar también deja seguir", async () => {
    const { llamadas, fetchImpl } = conCierre({ status: 400, json: { message: "Payment sessions are required" } });
    await makeMedusaStore(cfg, fetchImpl).aplicarEnvio("cart_1", "fija", "Medellín");
    expect(llamadas.some((l) => l.url.endsWith("/shipping-methods"))).toBe(true);
  });

  it("si la tienda falla al cerrar, no toca la bolsa", async () => {
    const { llamadas, fetchImpl } = conCierre({ status: 500, json: {} });
    const err = await makeMedusaStore(cfg, fetchImpl).ponerDireccion("cart_1", dir).catch((e) => e);
    expect(err).toBeInstanceOf(ErrorTienda);
    expect(err.paraCliente).toBe(false);
    expect(llamadas.some((l) => l.metodo === "POST" && l.url.endsWith("/carts/cart_1"))).toBe(false);
  });

  it("crearLink sobre un link vencido intenta cerrar antes de abrir otro cobro", async () => {
    const vencida = sesion({ data: { url: "u", vence: new Date(Date.now() - 1000).toISOString() } });
    const { llamadas, fetchImpl } = conCierre(pagada, [vencida]);
    const err = await makeMedusaStore(cfg, fetchImpl)
      .crearLink("cart_1", { nombre: "L", correo: "l@x.co", celular: "3001234567" })
      .catch((e) => e);
    expect(err.paraCliente).toBe(true);
    expect(llamadas.some((l) => l.url.endsWith("/complete"))).toBe(true);
    expect(llamadas.some((l) => l.url.includes("/payment-collections"))).toBe(false);
  });

  it("sin sesión de Efipay no intenta cerrar", async () => {
    const { llamadas, fetchImpl } = conCierre(pagada, [sesion({ provider_id: "pp_system_default" })]);
    await makeMedusaStore(cfg, fetchImpl).ponerDireccion("cart_1", dir);
    expect(llamadas.some((l) => l.url.endsWith("/complete"))).toBe(false);
  });

  it("en una bolsa recién creada no pregunta por cobros", async () => {
    const { llamadas, fetchImpl } = conCierre(pagada);
    const s = makeMedusaStore(cfg, fetchImpl);
    const fetchCrear = falso(() => ({ json: { cart: cart() } }));
    const nueva = makeMedusaStore(cfg, fetchCrear.fetchImpl);
    await nueva.crearBolsa({ email: "a@b.co", items: [{ variantId: "v1", cantidad: 1 }], metadata: {} });
    await nueva.ponerDireccion("cart_1", dir);
    expect(fetchCrear.llamadas.some((l) => l.url.includes("payment_sessions"))).toBe(false);
    expect(fetchCrear.llamadas.some((l) => l.url.endsWith("/complete"))).toBe(false);
    // Otra instancia que no la creó sí revisa.
    await s.ponerDireccion("cart_1", dir).catch(() => null);
    expect(llamadas.some((l) => l.url.includes("payment_sessions"))).toBe(true);
  });
});

describe("fallas técnicas que no se disfrazan", () => {
  it("cerrar con un 200 ilegible es una falla técnica y no toca la bolsa", async () => {
    const { llamadas, fetchImpl } = falso((l) => {
      if (l.url.includes("payment_sessions"))
        return { json: { cart: { payment_collection: { payment_sessions: [sesion({})] } } } };
      return undefined;
    });
    const raro = (async (url: string, init?: RequestInit) =>
      String(url).endsWith("/complete") ? new Response("<html>", { status: 200 }) : fetchImpl(url, init)) as unknown as typeof fetch;
    const err = await makeMedusaStore(cfg, raro)
      .ponerDireccion("cart_1", { nombre: "L", correo: "l@x.co", linea1: "C 1", ciudad: "Cali", departamento: "Valle", celular10: "3001234567" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(FallaTienda);
    expect(llamadas.some((l) => l.metodo === "POST" && l.url.endsWith("/carts/cart_1"))).toBe(false);
  });

  it("aplicarEnvio con la tienda caída escala en vez de pedir elegir otra vez", async () => {
    const { fetchImpl } = falso((l) => {
      if (l.url.includes("/store/shipping-options")) return { json: { shipping_options: [opcion("so_t", "transportadora", null)] } };
      if (l.url.endsWith("/perfiles")) return { json: { perfiles: ["sp1"] } };
      if (l.url.includes("payment_sessions")) return { json: { cart: {} } };
      if (l.url.endsWith("/shipping-methods")) return { status: 500, json: {} };
      return undefined;
    });
    const err = await makeMedusaStore(cfg, fetchImpl).aplicarEnvio("cart_1", "t:Servientrega", "Medellín").catch((e) => e);
    expect(err).toBeInstanceOf(FallaTienda);
    expect(err.paraCliente).toBe(false);
  });
});

