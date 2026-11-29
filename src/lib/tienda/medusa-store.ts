import type { DB } from "@/lib/db/client";
import { getCatalogConfig } from "@/lib/agent/integrations/catalog/config";
import { elegirEnvios, type OpcionEnvio, TRANSPORTADORA } from "./envio";

export type TiendaCfg = { backendUrl: string; publishableKey: string; regionId?: string };

export type BolsaMedusa = {
  id: string;
  total: number;
  shipping_total: number;
  email: string | null;
  items: {
    variant_id: string;
    title: string;
    product_title?: string;
    variant_title?: string | null;
    quantity: number;
    unit_price: number;
  }[];
  metadata: Record<string, unknown> | null;
};

export type LinkVivo = { url: string; vence: Date; monto: number };

/** Una forma de llevar la bolsa: clave "fija" o "t:<transportadora>". */
export type OpcionCompra = { clave: string; nombre: string; precio: number; dias: number | null };

export type Direccion = {
  nombre: string;
  /** Va con la dirección: Medusa manda el correo del pedido al email de la bolsa. */
  correo: string;
  linea1: string;
  linea2?: string;
  ciudad: string;
  departamento: string;
  celular10: string;
};

/** `paraCliente`: el mensaje se puede decir tal cual al comprador. */
export class ErrorTienda extends Error {
  constructor(
    msg: string,
    readonly paraCliente: boolean,
  ) {
    super(msg);
    this.name = "ErrorTienda";
  }
}

/**
 * Falla técnica (la tienda caída, un 4xx/5xx, una respuesta ilegible). El detalle es para el
 * log: al modelo solo le llega que escale a una persona.
 */
export class FallaTienda extends ErrorTienda {
  constructor(msg: string) {
    super(msg, false);
    this.name = "FallaTienda";
  }
}

export type MedusaStore = {
  crearBolsa(i: {
    email: string;
    items: { variantId: string; cantidad: number }[];
    metadata: Record<string, string>;
  }): Promise<BolsaMedusa>;
  cambiarItems(cartId: string, items: { variantId: string; cantidad: number }[]): Promise<BolsaMedusa>;
  ponerDireccion(cartId: string, d: Direccion): Promise<BolsaMedusa>;
  opcionesDeEnvio(cartId: string, ciudad: string, departamento: string): Promise<OpcionCompra[] | null>;
  aplicarEnvio(cartId: string, clave: string, ciudad: string): Promise<BolsaMedusa>;
  crearLink(cartId: string, cliente: { nombre: string; correo: string; celular: string }): Promise<LinkVivo>;
  linkVivo(cartId: string): Promise<LinkVivo | null>;
  leerBolsa(cartId: string): Promise<BolsaMedusa>;
};

const EFIPAY = "pp_efipay_efipay";
const FIJA = "fija";
const T = "t:";
const TOPE_MS = 10_000;
/** Cerrar la bolsa autoriza el pago con Efipay: tarda más que una llamada normal (igual que la tienda). */
const TOPE_CIERRE_MS = 45_000;

/** El dinero llegó pero no hay pedido en Lula: nunca se abre otro cobro. */
export const PAGO_SIN_CERRAR =
  "Tu pago ya llegó, pero el pedido no se alcanzó a cerrar. No pagues otra vez: lo estamos revisando y te escribimos.";
const COBRADA = ["authorized", "captured"];
const ESTADOS_VIVOS = ["pending", "authorized", "captured", "requires_more"];

type OpcionMedusa = {
  id: string;
  name: string;
  shipping_profile_id?: string | null;
  type?: { code: string } | null;
  calculated_price?: { calculated_amount: number | null } | null;
  service_zone?: {
    fulfillment_set?: { location?: { address?: { city?: string | null } | null } | null } | null;
  } | null;
};
type Cotizada = { transportadora: string; precio: number; dias: number | null };
type SesionMedusa = {
  provider_id?: string;
  status?: string;
  amount?: number | string;
  data?: { url?: string; vence?: string } | null;
};
type Item = { variant_id?: string; id: string; quantity: number };

/** Cliente de la API pública (Store) de Medusa v2. `fetchImpl` se inyecta en las pruebas. */
export function makeMedusaStore(cfg: TiendaCfg, fetchImpl: typeof fetch = fetch): MedusaStore {
  const base = cfg.backendUrl.replace(/\/+$/, "");
  let region = cfg.regionId?.trim() || null;

  async function medusa<R>(ruta: string, metodo = "GET", cuerpo?: unknown): Promise<R> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}/store${ruta}`, {
        method: metodo,
        headers: {
          "x-publishable-api-key": cfg.publishableKey,
          ...(cuerpo === undefined ? {} : { "content-type": "application/json" }),
        },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(TOPE_MS),
      });
    } catch {
      throw new FallaTienda("La tienda no respondió a tiempo.");
    }
    if (!res.ok) throw new FallaTienda(`La tienda respondió ${res.status} en ${metodo} ${ruta}.`);
    try {
      return (await res.json()) as R;
    } catch {
      throw new FallaTienda("La tienda respondió algo ilegible.");
    }
  }

  async function regionId(): Promise<string> {
    if (region) return region;
    const { regions } = await medusa<{ regions: { id: string }[] }>("/regions");
    const id = regions?.[0]?.id;
    if (!id) throw new FallaTienda("La tienda no tiene región configurada.");
    region = id;
    return id;
  }

  const bolsa = (cart: BolsaMedusa): BolsaMedusa => ({
    id: cart.id,
    total: Number(cart.total ?? 0),
    shipping_total: Number(cart.shipping_total ?? 0),
    email: cart.email ?? null,
    items: (cart.items ?? []).map((i) => ({
      variant_id: i.variant_id,
      title: i.title,
      product_title: i.product_title,
      variant_title: i.variant_title,
      quantity: i.quantity,
      unit_price: Number(i.unit_price),
    })),
    metadata: cart.metadata ?? null,
  });

  const leerBolsa = async (id: string) => bolsa((await medusa<{ cart: BolsaMedusa }>(`/carts/${id}`)).cart);

  async function opcionesEnvio(id: string): Promise<OpcionEnvio[]> {
    const { shipping_options } = await medusa<{ shipping_options: OpcionMedusa[] }>(
      `/shipping-options?cart_id=${id}`,
    );
    return shipping_options.flatMap((o) => {
      const codigo = o.type?.code ?? "";
      // La de transportadora no trae tarifa: su precio sale de la cotización.
      const precio = codigo === TRANSPORTADORA ? 0 : o.calculated_price?.calculated_amount;
      if (precio === null || precio === undefined) return [];
      return {
        id: o.id,
        nombre: o.name,
        precio,
        codigo,
        perfil: o.shipping_profile_id ?? null,
        ciudadOrigen: o.service_zone?.fulfillment_set?.location?.address?.city ?? null,
      };
    });
  }

  async function envios(id: string, ciudad: string) {
    const [opciones, { perfiles }] = await Promise.all([
      opcionesEnvio(id),
      medusa<{ perfiles: string[] }>(`/carts/${id}/perfiles`),
    ]);
    const transportadora =
      perfiles.length > 1
        ? null
        : (opciones.find(
            (o) => o.codigo === TRANSPORTADORA && (!perfiles.length || o.perfil === perfiles[0]),
          ) ?? null);
    return { fijas: elegirEnvios(opciones, perfiles, ciudad), transportadora };
  }

  async function cotizar(id: string, ciudad: string, departamento: string): Promise<Cotizada[]> {
    const q = new URLSearchParams({ ciudad, departamento });
    try {
      return (await medusa<{ opciones: Cotizada[] }>(`/carts/${id}/transportadoras?${q}`)).opciones;
    } catch {
      // Sin Envia se cobra la tarifa de la tienda: no se deja de vender.
      return [];
    }
  }

  const aLink = (s: SesionMedusa): LinkVivo | null => {
    const vence = Date.parse(s.data?.vence ?? "");
    // Sin fecha conocida no se arriesga: cuenta como vencido.
    if (!s.data?.url || !vence || vence <= Date.now()) return null;
    return { url: s.data.url, vence: new Date(vence), monto: Number(s.amount ?? 0) };
  };

  const vivaEfipay = (s: SesionMedusa) =>
    s.provider_id === EFIPAY && ESTADOS_VIVOS.includes(s.status ?? "") && aLink(s) !== null;

  async function listaSesiones(cartId: string): Promise<SesionMedusa[]> {
    const { cart } = await medusa<{
      cart: { payment_collection?: { payment_sessions?: SesionMedusa[] | null } | null };
    }>(`/carts/${cartId}?fields=*payment_collection.payment_sessions`);
    return cart.payment_collection?.payment_sessions ?? [];
  }

  /** Cobrada sin pedido: abrir otro cobro borraría la sesión pagada y el cliente pagaría dos veces. */
  function frenarSiCobrada(lista: SesionMedusa[]): SesionMedusa[] {
    if (lista.some((s) => s.provider_id === EFIPAY && COBRADA.includes(s.status ?? "")))
      throw new ErrorTienda(PAGO_SIN_CERRAR, true);
    return lista;
  }

  /** Sesiones de pago de la bolsa; si una Efipay ya está cobrada, se frena sin importar `vence`. */
  const sesiones = async (cartId: string) => frenarSiCobrada(await listaSesiones(cartId));

  /**
   * Como `cerrar()` de la tienda: POST /carts/:id/complete. Si sale el pedido, el pago llegó
   * (el webhook lo marca pagado) y la bolsa no se toca. Si Medusa devuelve la bolsa o un
   * rechazo 4xx, el pago no pasó y se sigue. Si la tienda falla, no se arriesga.
   */
  async function cerrar(cartId: string): Promise<void> {
    const ruta = `/carts/${cartId}/complete`;
    let res: Response;
    try {
      res = await fetchImpl(`${base}/store${ruta}`, {
        method: "POST",
        headers: { "x-publishable-api-key": cfg.publishableKey },
        signal: AbortSignal.timeout(TOPE_CIERRE_MS),
      });
    } catch {
      throw new FallaTienda("La tienda no respondió a tiempo.");
    }
    if (res.status >= 500) throw new FallaTienda(`La tienda respondió ${res.status} en POST ${ruta}.`);
    if (!res.ok) return;
    const fin = (await res.json().catch(() => null)) as { type?: string } | null;
    // Sin saber si salió el pedido no se toca la bolsa: podría borrar un pago que ya llegó.
    if (!fin || typeof fin !== "object") throw new FallaTienda(`La tienda respondió algo ilegible en POST ${ruta}.`);
    if (fin.type === "order") throw new ErrorTienda(PAGO_SIN_CERRAR, true);
  }

  // Bolsas sin cobro de Efipay que esta instancia ya conoce: no se vuelve a preguntar.
  const sinCobro = new Set<string>();

  /**
   * Antes de cambiar una bolsa: cambiarla borra sus sesiones de pago. Si tiene una de Efipay,
   * primero se intenta cerrar, por si ese link ya se pagó y Medusa aún no lo sabe.
   */
  async function antesDeTocar(cartId: string): Promise<void> {
    if (sinCobro.has(cartId)) return;
    const lista = await listaSesiones(cartId);
    if (!lista.some((s) => s.provider_id === EFIPAY)) {
      sinCobro.add(cartId);
      return;
    }
    await cerrar(cartId);
    frenarSiCobrada(lista);
  }

  return {
    async crearBolsa({ email, items, metadata }) {
      const { cart } = await medusa<{ cart: BolsaMedusa }>("/carts", "POST", {
        region_id: await regionId(),
        email,
        items: items.map((i) => ({ variant_id: i.variantId, quantity: i.cantidad })),
        metadata,
      });
      sinCobro.add(cart.id);
      return bolsa(cart);
    },

    async cambiarItems(cartId, items) {
      await antesDeTocar(cartId);
      const { cart } = await medusa<{ cart: { items?: Item[] } }>(`/carts/${cartId}`);
      const actuales = cart.items ?? [];
      const quiere = new Map(items.map((i) => [i.variantId, i.cantidad]));
      for (const l of actuales) {
        const q = quiere.get(l.variant_id ?? "");
        if (q === undefined) await medusa(`/carts/${cartId}/line-items/${l.id}`, "DELETE");
        else if (q !== l.quantity) await medusa(`/carts/${cartId}/line-items/${l.id}`, "POST", { quantity: q });
      }
      const ya = new Set(actuales.map((l) => l.variant_id));
      for (const i of items)
        if (!ya.has(i.variantId))
          await medusa(`/carts/${cartId}/line-items`, "POST", { variant_id: i.variantId, quantity: i.cantidad });
      return leerBolsa(cartId);
    },

    async ponerDireccion(cartId, d) {
      await antesDeTocar(cartId);
      const [nombre = "", ...apellidos] = d.nombre.trim().split(/\s+/);
      const direccion = {
        first_name: nombre,
        last_name: apellidos.join(" "),
        address_1: d.linea1,
        address_2: d.linea2 || undefined,
        city: d.ciudad,
        province: d.departamento,
        country_code: "co",
        phone: `+57${d.celular10}`,
      };
      const { cart } = await medusa<{ cart: BolsaMedusa }>(`/carts/${cartId}`, "POST", {
        // En una bolsa reutilizada el email sería el del pedido anterior: se pone el de ahora.
        email: d.correo,
        shipping_address: direccion,
        billing_address: direccion,
      });
      return bolsa(cart);
    },

    async opcionesDeEnvio(cartId, ciudad, departamento) {
      const { fijas, transportadora } = await envios(cartId, ciudad);
      const fija: OpcionCompra | null = fijas && {
        clave: FIJA,
        nombre: (fijas.length === 1 && fijas[0]?.nombre) || "Envío",
        precio: fijas.reduce((n, e) => n + e.precio, 0),
        dias: null,
      };
      const cotizadas = transportadora && departamento ? await cotizar(cartId, ciudad, departamento) : [];
      if (!cotizadas.length) return fija && [fija];
      const local = fijas?.some((e) => e.codigo === "ciudad") ? fija : null;
      return [
        ...(local ? [local] : []),
        ...cotizadas.map((c) => ({
          clave: `${T}${c.transportadora}`,
          nombre: c.transportadora,
          precio: c.precio,
          dias: c.dias,
        })),
      ].sort((a, b) => a.precio - b.precio);
    },

    async aplicarEnvio(cartId, clave, ciudad) {
      await antesDeTocar(cartId);
      const { fijas, transportadora } = await envios(cartId, ciudad);
      const elegida = clave.startsWith(T) ? clave.slice(T.length) : null;
      const otraVez = () =>
        new ErrorTienda("No pudimos confirmar el envío con esa transportadora. Hay que elegir otra vez.", true);
      // Eligió transportadora y ya no se ofrece: cobrar la fija sería cobrar algo distinto.
      if (elegida && !transportadora) throw otraVez();
      // El precio no viaja desde Lula: Medusa vuelve a cotizar la elegida.
      const poner = elegida
        ? [{ option_id: transportadora?.id, data: { transportadora: elegida } }]
        : fijas?.map((e) => ({ option_id: e.id }));
      if (!poner) throw new ErrorTienda("Todavía no llegamos a esa ciudad.", true);
      let final: BolsaMedusa | null = null;
      for (const cuerpo of poner) {
        try {
          final = (await medusa<{ cart: BolsaMedusa }>(`/carts/${cartId}/shipping-methods`, "POST", cuerpo)).cart;
        } catch (e) {
          // Ya no llega allá, o Envia no contestó: que vuelva a elegir.
          // Una falla técnica (tienda caída, 5xx) no es culpa de la transportadora: se escala.
          if (elegida && e instanceof ErrorTienda && !(e instanceof FallaTienda)) throw otraVez();
          throw e;
        }
      }
      return final ? bolsa(final) : leerBolsa(cartId);
    },

    async crearLink(cartId, cliente) {
      // Reemplazar una sesión vencida la borra: primero se intenta cerrar la bolsa.
      sinCobro.delete(cartId);
      await antesDeTocar(cartId);
      const { payment_collection: pc } = await medusa<{ payment_collection: { id: string } }>(
        "/payment-collections",
        "POST",
        { cart_id: cartId },
      );
      const res = await medusa<{ payment_collection: { payment_sessions?: SesionMedusa[] | null } }>(
        `/payment-collections/${pc.id}/payment-sessions`,
        "POST",
        { provider_id: EFIPAY, data: { cart_id: cartId, cliente } },
      );
      const sesion = res.payment_collection.payment_sessions?.find((s) => s.provider_id === EFIPAY);
      const link = sesion && aLink(sesion);
      if (!link) throw new FallaTienda("Efipay no devolvió el link de pago.");
      sinCobro.delete(cartId);
      return link;
    },

    async linkVivo(cartId) {
      const s = (await sesiones(cartId)).find(vivaEfipay);
      return s ? aLink(s) : null;
    },

    leerBolsa,
  };
}

/** La tienda de la org, o null si su catálogo no es Medusa. */
export async function tiendaDeOrg(db: DB, orgId: string): Promise<MedusaStore | null> {
  const c = await getCatalogConfig(db, orgId);
  if (c?.provider !== "medusa") return null;
  const backendUrl = String(c.config.backendUrl ?? "").trim();
  const publishableKey = c.credentials.publishableKey?.trim();
  if (!backendUrl || !publishableKey) return null;
  const regionId = typeof c.config.regionId === "string" ? c.config.regionId : undefined;
  return makeMedusaStore({ backendUrl, publishableKey, regionId });
}
