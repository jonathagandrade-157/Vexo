import { redirect } from "next/navigation";

/**
 * JON-266 F — os pedidos dos marketplaces passaram a viver na aba "Marketplaces" de Pedidos. Link antigo, favorito
 * ou notificação continuam funcionando: a rota redireciona e leva junto os filtros que já tinham (canal, situação,
 * período, estoque, página). O detalhe do pedido (`/painel/canais/pedidos/[id]`) segue nesta pasta.
 */
export default async function PedidosDosCanaisRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = new URLSearchParams({ canal: "marketplaces" });
  for (const key of ["channel", "status", "period", "stock", "page"]) {
    const value = params[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (first) next.set(key, first);
  }
  redirect(`/painel/pedidos?${next.toString()}`);
}
