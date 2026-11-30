import { notFound } from "next/navigation";
import { requireOrg } from "@/lib/auth/session";
import { requireModuleAccess } from "@/lib/billing/require-module";
import { db } from "@/lib/db/client";
import { getOrder } from "@/lib/agent/catalog/orders";
import { direccionDeTienda, enlaceMedusa, envioDeTienda } from "@/lib/tienda/detalle";
import { OrderSheet } from "../../_components/order-sheet";
import { OrderDetail } from "./_detail";

export const dynamic = "force-dynamic";

// Parseo tolerante: un JSON malformado (escrito por el agente/integraciones) NO debe
// tumbar la página con un 500.
function safeParse<T>(json: string | null, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

export default async function PedidoPage({ params }: { params: Promise<{ id: string }> }) {
  await requireModuleAccess("agente");
  const { orgId } = await requireOrg();
  const { id } = await params;
  const order = await getOrder(db, orgId, id);
  if (!order) notFound();

  const items = safeParse<Array<{ nombre: string; cantidad: number; subtotal: number; precioUnitario: number; variantLabel?: string }>>(order.itemsJson, []);
  // Los cobros de la tienda guardan otra forma (linea1/linea2, nombre/precio de la opción elegida).
  const deTienda = order.paymentMethod === "efipay_tienda";
  const address = deTienda
    ? direccionDeTienda(order.shippingAddressJson)
    : safeParse<{ destinatario?: string; telefono?: string; departamento?: string; ciudad?: string; direccion?: string; barrio?: string; indicaciones?: string } | null>(order.shippingAddressJson, null);
  const quote = deTienda
    ? envioDeTienda(order.shippingQuoteJson)
    : safeParse<{ carrier?: string; priceCop?: number | null; deliveryDays?: number | null } | null>(order.shippingQuoteJson, null);

  return (
    <OrderSheet>
      <OrderDetail
      id={order.id}
      numero={order.numero}
      status={order.status}
      dispatched={!!order.dispatchedAt}
      totalCop={order.totalCop}
      paymentMethod={order.paymentMethod}
      medusaOrderId={order.medusaOrderId}
      medusaOrderUrl={deTienda ? enlaceMedusa(order.medusaOrderUrl) : null}
      medusaDisplayId={order.medusaDisplayId}
      comprobanteMediaId={order.comprobanteMediaId}
      pagoPorVerificar={!!order.pagoReportadoAt && order.status !== "pagado" && order.status !== "cancelado"}
      contactName={order.contactName}
      phone={order.phone}
      city={order.city}
      conversationId={order.conversationId}
      items={items}
      address={address}
      quote={quote}
      createdAt={order.createdAt.getTime()}
      />
    </OrderSheet>
  );
}
