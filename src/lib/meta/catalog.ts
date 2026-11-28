/**
 * Nombres de productos del catálogo de Meta conectado a la línea. Un carrito
 * de WhatsApp solo trae el código de cada producto (retailer_id); el nombre
 * vive en el catálogo. Necesita que el token tenga catalog_management.
 */

const GRAPH_API = "https://graph.facebook.com/v22.0";
// Corre dentro del webhook: mejor un pedido sin nombres que una reentrega.
const ESPERA_MS = 4000;

export async function nombresDelCatalogo(
  accessToken: string,
  catalogId: string | null,
  retailerIds: readonly string[],
): Promise<Map<string, string>> {
  const nombres = new Map<string, string>();
  const ids = [...new Set(retailerIds)];
  if (!catalogId || !ids.length) return nombres;
  const url = new URL(`${GRAPH_API}/${encodeURIComponent(catalogId)}/products`);
  url.searchParams.set("fields", "retailer_id,name");
  url.searchParams.set("filter", JSON.stringify({ retailer_id: { is_any: ids } }));
  url.searchParams.set("limit", String(Math.min(ids.length, 100)));
  try {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(ESPERA_MS),
    });
    if (!res.ok) {
      console.error("[catalogo] Meta no dio los nombres", res.status);
      return nombres;
    }
    const body = (await res.json()) as { data?: { retailer_id?: unknown; name?: unknown }[] };
    for (const p of body.data ?? [])
      if (typeof p.retailer_id === "string" && typeof p.name === "string" && p.name.trim())
        nombres.set(p.retailer_id, p.name.trim());
  } catch (e) {
    console.error("[catalogo] Meta no respondió", e instanceof Error ? e.message : e);
  }
  return nombres;
}
