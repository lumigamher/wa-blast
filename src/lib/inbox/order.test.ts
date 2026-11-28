import { describe, expect, it } from "vitest";
import { leerPedido, resumenPedido } from "./order";
import { parseInboundMessage } from "./parse-inbound";

// Así llega un carrito del catálogo de WhatsApp (type "order").
const carrito = {
  from: "573001112233",
  id: "wamid.order1",
  timestamp: "1786000000",
  type: "order",
  order: {
    catalog_id: "cat_1",
    text: "Lo necesito para el viernes",
    product_items: [
      { product_retailer_id: "variant_n", quantity: 2, item_price: 200000, currency: "COP" },
      { product_retailer_id: "variant_r", quantity: "1", item_price: "90000", currency: "COP" },
    ],
  },
};

describe("leerPedido", () => {
  it("saca catálogo, nota y productos aunque Meta mande números como texto", () => {
    expect(leerPedido(carrito)).toEqual({
      catalogId: "cat_1",
      nota: "Lo necesito para el viernes",
      items: [
        { retailerId: "variant_n", cantidad: 2, precio: 200000, moneda: "COP" },
        { retailerId: "variant_r", cantidad: 1, precio: 90000, moneda: "COP" },
      ],
    });
  });

  it("descarta productos sin id o con cantidad inválida, y sin productos no hay pedido", () => {
    const p = leerPedido({
      type: "order",
      order: {
        product_items: [
          { quantity: 1, item_price: 5, currency: "COP" },
          { product_retailer_id: "v1", quantity: 0, item_price: 5, currency: "COP" },
          { product_retailer_id: "v2", quantity: 1, item_price: 5, currency: "COP" },
        ],
      },
    });
    expect(p?.items.map((i) => i.retailerId)).toEqual(["v2"]);
    expect(p?.catalogId).toBeNull();
    expect(p?.nota).toBeNull();
    expect(leerPedido({ type: "order", order: { product_items: [] } })).toBeNull();
    expect(leerPedido({ type: "text" })).toBeNull();
  });
});

describe("resumenPedido", () => {
  it("con nombres: cantidad, nombre, subtotal, total y la nota del cliente", () => {
    const nombres = new Map([
      ["variant_n", "Audífonos · Negro"],
      ["variant_r", "Audífonos · Rosa"],
    ]);
    expect(resumenPedido(leerPedido(carrito)!, nombres)).toBe(
      [
        "Pedido del catálogo: 3 productos, total $490.000",
        "2 × Audífonos · Negro = $400.000",
        "1 × Audífonos · Rosa = $90.000",
        "Nota del cliente: Lo necesito para el viernes",
      ].join("\n"),
    );
  });

  it("sin nombre usa el código del producto", () => {
    const p = leerPedido({ ...carrito, order: { product_items: [carrito.order.product_items[1]] } })!;
    expect(resumenPedido(p)).toBe(["Pedido del catálogo: 1 producto, total $90.000", "1 × variant_r = $90.000"].join("\n"));
  });

  it("con monedas mezcladas no suma un total", () => {
    const p = leerPedido({
      type: "order",
      order: {
        product_items: [
          { product_retailer_id: "a", quantity: 1, item_price: 1000, currency: "COP" },
          { product_retailer_id: "b", quantity: 1, item_price: 12.5, currency: "USD" },
        ],
      },
    })!;
    expect(resumenPedido(p).split("\n")).toEqual([
      "Pedido del catálogo: 2 productos",
      "1 × a = $1.000",
      "1 × b = USD 12,5",
    ]);
  });
});

describe("parseInboundMessage con un carrito", () => {
  it("queda como pedido con su resumen y el payload completo", () => {
    const parsed = parseInboundMessage(carrito);
    expect(parsed.type).toBe("order");
    expect(parsed.body).toBe(resumenPedido(leerPedido(carrito)!));
    expect(JSON.parse(parsed.payloadJson!).order.catalog_id).toBe("cat_1");
    expect(parsed.mediaId).toBeNull();
  });
});
