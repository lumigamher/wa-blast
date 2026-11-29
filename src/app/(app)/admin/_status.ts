export type SubStatus = "none" | "active" | "expired" | "suspended";

/** Misma regla que getSubscription (lib/billing), pero sobre la fila ya traída con el join. */
export function subscriptionStatusFromRow(
  row: { status: string | null; paidUntil: Date | null } | null,
  now: number = Date.now(),
): SubStatus {
  if (!row || row.status === null) return "none";
  if (row.status === "suspended") return "suspended";
  if (!row.paidUntil) return "none";
  return row.paidUntil.getTime() > now ? "active" : "expired";
}
