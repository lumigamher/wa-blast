"use server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db/client";
import { requireOrg, requireOrgAdmin } from "@/lib/auth/session";
import { createTag, deleteTag } from "@/lib/contacts/tags";

export async function createTagAction(formData: FormData) {
  const { orgId } = await requireOrg();
  const name = String(formData.get("name") ?? "").trim();
  const color = String(formData.get("color") ?? "#888888");
  if (!name) return;
  await createTag(db, orgId, name, color);
  revalidatePath("/contactos/tags");
}

export async function deleteTagAction(tagId: string) {
  const admin = await requireOrgAdmin();
  if (!admin.ok) return { ok: false as const, error: admin.error };
  await deleteTag(db, admin.orgId, tagId);
  revalidatePath("/contactos/tags");
  return { ok: true as const };
}
