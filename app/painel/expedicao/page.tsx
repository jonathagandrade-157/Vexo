import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { OpenFulfillmentButton } from "@/components/painel/fulfillment/fulfillment-forms";
import { loadFulfillmentQueue, parseFulfillmentStage, type FulfillmentStage } from "@/features/fulfillment/fulfillment-data";
import { FULFILLMENT_STATUS_LABELS } from "@/features/fulfillment/fulfillment-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Expedição — Only Seller" };

const STAGE_NOTICE: Record<FulfillmentStage, string> = {
  despachar: "Mostrando só pedidos com volume conferido esperando o despacho.",
  retirada: "Mostrando só pedidos prontos esperando o cliente retirar.",
};

export default async function FulfillmentQueuePage({ searchParams }: { searchParams: Promise<{ etapa?: string }> }) {
  const stage = parseFulfillmentStage((await searchParams).etapa);
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "fulfillment.operate" });
  if (!canOperate) return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para a expedição desta loja.</p>;
  const result = await loadFulfillmentQueue(tenant.id, stage);
  const queue = result.status === "ok" ? result.entries : [];
  const channels = [...new Set(queue.map((q) => q.channel))];

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="font-headline text-headline-md text-on-surface">Expedição</h1>
        <p className="font-body text-body-md text-on-surface-variant">
          Pedidos pagos do site e dos marketplaces. Separe por volume lendo o código de cada peça, confira, gere a etiqueta e despache — ou libere para retirada na loja. O estoque já foi
          reservado na venda: a expedição não baixa de novo.
        </p>
      </div>

      {stage ? (
        <p className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 font-body text-body-sm text-on-surface" data-testid="fulfillment-stage" data-total={queue.length} role="status">
          {STAGE_NOTICE[stage]}{" "}
          <Link className="font-semibold underline" href="/painel/expedicao">
            Mostrar todos
          </Link>
        </p>
      ) : null}

      {result.status === "error" ? (
        <p className="rounded-xl border border-error/30 bg-error-container/10 p-6 font-body text-body-md text-error" data-testid="fulfillment-error" role="alert">
          Não deu para carregar a fila agora. Atualize a página em alguns instantes.
        </p>
      ) : queue.length === 0 ? (
        <p className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-6 font-body text-body-md text-on-surface-variant" data-testid="fulfillment-empty">
          Nenhum pedido aguardando expedição.
        </p>
      ) : (
        channels.map((channel) => (
          <section className="flex flex-col gap-3" key={channel}>
            <h2 className="font-headline text-title-lg text-on-surface">{channel}</h2>
            <ul className="flex flex-col gap-2">
              {queue
                .filter((q) => q.channel === channel)
                .map((q) => (
                  <li
                    className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4"
                    data-testid={`queue-${q.reference}`}
                    key={q.source_id}
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="break-words font-label text-label-lg text-on-surface">
                        {q.reference}
                        {q.customer ? ` · ${q.customer}` : ""}
                      </span>
                      <span className="font-body text-body-sm text-on-surface-variant">
                        {q.items} {q.items === 1 ? "item" : "itens"} · {formatBrasilia(q.ordered_at, "dateTime")}
                        {q.fulfillment_status ? ` · ${FULFILLMENT_STATUS_LABELS[q.fulfillment_status]}` : ""}
                      </span>
                    </div>
                    {q.fulfillment_id ? (
                      <Link className="rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50" href={`/painel/expedicao/${q.fulfillment_id}`}>
                        Continuar
                      </Link>
                    ) : (
                      <OpenFulfillmentButton label="Separar" sourceId={q.source_id} sourceType={q.source_type} />
                    )}
                  </li>
                ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
