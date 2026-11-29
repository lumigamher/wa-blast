"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db/client";
import { requireOrg } from "@/lib/auth/session";
import { userSafeMessage } from "@/lib/auth/safe-error";
import { createQuickReply, deleteQuickReply } from "@/lib/inbox/quick-replies";

export async function createQuickReplyAction(input: { shortcut: string; body: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const { orgId } = await requireOrg();
    if (!input.shortcut?.trim() || !input.body?.trim()) {
      return { ok: false, error: "El atajo y el mensaje son obligatorios." };
    }
    await createQuickReply(db, orgId, input);
    revalidatePath("/configuracion/respuestas");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: userSafeMessage(e, "No se pudo crear la respuesta. Revisa que el atajo no esté repetido.", "createQuickReply") };
  }
}

export async function deleteQuickReplyAction(id: string): Promise<void> {
  const { orgId } = await requireOrg();
  await deleteQuickReply(db, orgId, id);
  revalidatePath("/configuracion/respuestas");
}
