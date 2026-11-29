import { asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db/client";
import { requireOrg } from "@/lib/auth/session";
import { toCsv } from "@/lib/format/csv";
import { campaignRecipients, campaigns } from "@/lib/db/schema";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { orgId } = await requireOrg();
  const [camp] = await db.select().from(campaigns).where(eq(campaigns.id, id));
  if (!camp || camp.orgId !== orgId) return NextResponse.json({ error: "not found" }, { status: 404 });

  const rows = await db
    .select()
    .from(campaignRecipients)
    .where(eq(campaignRecipients.campaignId, id))
    .orderBy(asc(campaignRecipients.id));

  const csv = toCsv(
    ["nombre", "telefono", "estado", "error", "wamid", "enviado_en"],
    rows.map((r) => [r.name, r.phone, r.status, r.error, r.wamid, r.sentAt ? r.sentAt.toISOString() : ""]),
  );

  return new NextResponse(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="campana-${camp.name.replaceAll(/[^a-zA-Z0-9-_]/g, "_")}.csv"`,
    },
  });
}
