import { requireModuleAccess } from "@/lib/billing/require-module";
import { OrdersBoard } from "../_components/orders-board";
import { getOrdersBoardData } from "../actions";

export default async function ListSlot() {
  await requireModuleAccess("agente");
  const initial = await getOrdersBoardData();
  return <OrdersBoard initial={initial} />;
}
