import { randomUUID } from "node:crypto";
import type { DB } from "@/lib/db/client";
import { conversationNotes } from "@/lib/db/schema";

/** Nota interna en la conversación del pedido (el pedido no tiene campo de notas). */
export async function notaDePedido(
  db: DB,
  p: { orgId: string; conversationId: string | null },
  body: string,
): Promise<void> {
  if (!p.conversationId) return;
  await db.insert(conversationNotes).values({
    id: randomUUID(),
    orgId: p.orgId,
    conversationId: p.conversationId,
    authorUserId: null,
    authorName: "Lula",
    body,
    createdAt: new Date(),
  });
}
