import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { env } from "@/lib/env";
import { atenderAvisoPedido, firmaValida } from "@/lib/tienda/aviso-pedido";

export const runtime = "nodejs";

// Aviso firmado de la tienda Medusa cuando un pedido de Lula se paga, se cancela o sale.
// Sin `tipo` es "pagado", como mandaba la tienda antes. Un tipo desconocido responde 400
// y la tienda reintenta.
const cuerpo = z.object({
  tipo: z.enum(["pagado", "cancelado", "despachado"]).default("pagado"),
  orderId: z.string().min(1),
  displayId: z.number().int().nonnegative(),
  cartId: z.string().min(1),
  total: z.number().nonnegative(),
  metadata: z.record(z.string(), z.unknown()),
  guia: z
    .object({
      numero: z.string().trim().min(1),
      url: z.string().nullish(),
      transportadora: z.string().nullish(),
    })
    .optional(),
});

export async function POST(req: Request) {
  const secreto = env.LULA_TIENDA_WEBHOOK_SECRET;
  if (!secreto) return NextResponse.json({ error: "not configured" }, { status: 503 });
  const crudo = await req.text();
  if (!firmaValida(crudo, req.headers.get("x-lula-firma"), secreto))
    return NextResponse.json({ error: "firma inválida" }, { status: 401 });

  let json: unknown;
  try {
    json = JSON.parse(crudo);
  } catch {
    return NextResponse.json({ error: "cuerpo inválido" }, { status: 400 });
  }
  const aviso = cuerpo.safeParse(json);
  if (!aviso.success) return NextResponse.json({ error: "cuerpo inválido" }, { status: 400 });

  const { tipo, orderId, displayId, cartId, total, metadata, guia } = aviso.data;
  const r = await atenderAvisoPedido(db, { tipo, orderId, displayId, cartId, total, metadata, ...(guia ? { guia } : {}) });
  return NextResponse.json({ ok: r.status === 200 }, { status: r.status });
}
