"use server";
import { revalidatePath } from "next/cache";
import { requireOrg } from "@/lib/auth/session";
import { checkModuleGate } from "@/lib/billing/access";
import { db } from "@/lib/db/client";
import { getBoardData, listOrders, countOrders, updateOrderStatus, setOrderDispatched, type OrderStatus, type BoardData } from "@/lib/agent/catalog/orders";

export type BoardColumnKey = "nuevos" | "confirmados" | "pagados" | "despachados";

export type OrdersBoardData = BoardData;

const SIN_ACCESO = "Tu plan no incluye el agente IA.";

/** Org de la sesión con el módulo "agente" activo; si no, el mensaje de error. */
async function accesoAgente(): Promise<{ orgId: string } | { error: string }> {
  const { orgId } = await requireOrg();
  if (!(await checkModuleGate(db, orgId, "agente"))) return { error: SIN_ACCESO };
  return { orgId };
}

export async function getOrdersBoardData(): Promise<OrdersBoardData> {
  const acceso = await accesoAgente();
  if ("error" in acceso) throw new Error(acceso.error);
  return getBoardData(db, acceso.orgId);
}

export async function getOrdersData(filters: { status?: OrderStatus; page?: number }) {
  const acceso = await accesoAgente();
  if ("error" in acceso) throw new Error(acceso.error);
  const { orgId } = acceso;
  const page = Math.max(1, filters.page ?? 1);
  const PAGE_SIZE = 30;
  const orders = await listOrders(db, orgId, { status: filters.status, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
  const total = await countOrders(db, orgId, { status: filters.status });
  return { orders, total, page, pageSize: PAGE_SIZE };
}

export async function updateOrderStatusAction(id: string, status: OrderStatus): Promise<{ ok: true } | { error: string }> {
  const acceso = await accesoAgente();
  if ("error" in acceso) return acceso;
  try {
    await updateOrderStatus(db, acceso.orgId, id, status);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath(`/pedidos/${id}`);
  revalidatePath("/pedidos");
  return { ok: true };
}

export async function setOrderDispatchedAction(id: string, dispatched: boolean): Promise<{ ok: true } | { error: string }> {
  const acceso = await accesoAgente();
  if ("error" in acceso) return acceso;
  try {
    await setOrderDispatched(db, acceso.orgId, id, dispatched);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Error" };
  }
  revalidatePath(`/pedidos/${id}`);
  revalidatePath("/pedidos");
  return { ok: true };
}
