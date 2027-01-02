import Link from "next/link";

import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import type { ProductElsewhere } from "@/features/products/product-elsewhere";
import { formatBrasilia } from "@/lib/date/brasilia";

type Channel = keyof typeof CHANNEL_LABELS;

/**
 * "Este produto em outros lugares" (JON-266 F): estoque, anúncios nos canais,
 * margem e pedidos do produto, com um link para cada tela de origem. Não
 * repete os dados dessas telas: mostra o resumo e leva até elas. Cada linha só
 * aparece se a pessoa pode abrir o destino.
 */
export function ProductElsewhereCard({
  productId,
  data,
  stock,
  can,
}: {
  productId: string;
  data: ProductElsewhere;
  stock: { quantity: number; threshold: number | null } | null;
  can: { inventory: boolean; margin: boolean; purchases: boolean; calculator?: boolean };
}) {
  const row = "flex flex-col gap-1 border-b border-line py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between";
  const linkClass = "w-fit font-label text-label-md text-fg underline underline-offset-4 hover:text-accent-fg";
  const lowStock = stock && stock.threshold !== null && stock.quantity <= stock.threshold;

  return (
    <section aria-labelledby="product-elsewhere-title" className="rounded-panel border border-line bg-panel p-6" data-testid="product-elsewhere">
      <h2 className="font-headline text-title-lg text-fg" id="product-elsewhere-title">
        Este produto em outros lugares
      </h2>
      <ul className="mt-2">
        {can.inventory ? (
          <li className={row}>
            <span className="font-body text-body-md text-fg">
              Estoque:{" "}
              {stock ? (
                <strong className="tabular-nums">{stock.quantity} un.</strong>
              ) : (
                "sem controle de estoque"
              )}
              {lowStock ? <span className="ml-2 font-label text-label-sm text-critical">abaixo do mínimo</span> : null}
            </span>
            <span className="flex flex-wrap gap-4">
              <Link className={linkClass} href={`/painel/estoque/item?produto=${productId}`}>
                Ver estoque
              </Link>
              {lowStock && can.purchases ? (
                <Link className={linkClass} data-testid="product-buy-link" href={`/painel/compras/novo?produto=${productId}`}>
                  Comprar
                </Link>
              ) : null}
            </span>
          </li>
        ) : null}
        {data.listings ? (
          <li className={row}>
            <span className="font-body text-body-md text-fg">
              Anúncios nos canais:{" "}
              {data.listings.length === 0
                ? "nenhum vinculado"
                : data.listings.map((l) => `${CHANNEL_LABELS[l.channel as Channel] ?? l.channel} (${l.count})`).join(", ")}
            </span>
            <Link className={linkClass} href="/painel/canais/anuncios">
              Ver anúncios
            </Link>
          </li>
        ) : null}
        {can.margin ? (
          <li className={row}>
            <span className="font-body text-body-md text-fg">Margem e lucro por produto</span>
            <Link className={linkClass} href="/painel/financeiro/margem?visao=produto">
              Ver margem
            </Link>
          </li>
        ) : null}
        {can.calculator ? (
          <li className={row}>
            <span className="font-body text-body-md text-fg">Quanto sobra ou que preço cobrar em cada canal</span>
            <Link className={linkClass} data-testid="product-simulate-price" href={`/painel/financeiro/calculadora?produto=${productId}`}>
              Simular preço
            </Link>
          </li>
        ) : null}
        {data.orders ? (
          <li className={row}>
            <span className="font-body text-body-md text-fg">
              Pedidos do site com este produto:{" "}
              {data.orders.count === 0 ? (
                "nenhum ainda"
              ) : (
                <span className="inline-flex flex-wrap gap-x-3">
                  {data.orders.recent.map((o) => (
                    <Link className="underline underline-offset-4" href={`/painel/pedidos/${o.id}`} key={o.id}>
                      {o.number} <span className="text-fg-muted">({formatBrasilia(o.at, "date")})</span>
                    </Link>
                  ))}
                </span>
              )}
            </span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
