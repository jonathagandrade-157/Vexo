import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AbandonedCartRow, type AbandonedCartRowData } from "@/components/painel/abandoned-carts/abandoned-cart-row";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { buttonClassName } from "@/components/ui/button";
import {
  buildReminderMessage,
  DEFAULT_PERIOD,
  formatReais,
  listAbandoned,
  parsePeriod,
  PERIOD_OPTIONS,
  RETENTION_DAYS,
  summarize,
  summarizeItems,
} from "@/features/abandoned-carts/core";
import { buildCartLinks, isAbandonedCartRecoveryEnabled, listAbandonedCartRecords } from "@/features/abandoned-carts/data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { formatBrasilia } from "@/lib/date/brasilia";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Carrinhos abandonados" };
export const dynamic = "force-dynamic";

/**
 * Vendas → Carrinhos abandonados (K5). Só aparecem clientes que deram o aceite no checkout. Ver exige `orders.view`
 * (a mesma permissão de Pedidos; a RLS da tabela repete a regra) e o recurso `abandoned_cart_recovery` no plano.
 * Lembrar e apagar exigem `orders.update`. Nada é enviado automaticamente: o botão abre o WhatsApp da própria loja.
 */
export default async function AbandonedCartsPage({ searchParams }: { searchParams: Promise<{ periodo?: string | string[] }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const period = parsePeriod((await searchParams).periodo);
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canAct }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "orders.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "orders.update" }),
  ]);

  const header = (
    <div className="flex flex-col gap-2">
      <h1 className="font-headline text-headline-md text-fg">Carrinhos abandonados</h1>
      <p className="max-w-3xl font-body text-body-sm text-fg-muted">
        Clientes que montaram um carrinho, deixaram e-mail ou WhatsApp com o aceite no checkout e não terminaram a compra. Um carrinho conta como abandonado depois de 1 hora sem
        pedido e some desta lista quando vira pedido.
      </p>
    </div>
  );

  if (!canView) {
    return (
      <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
        {header}
        <PanelEmptyState description="Sua função não tem acesso aos pedidos desta loja." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  if (!(await isAbandonedCartRecoveryEnabled(tenant.id))) {
    return (
      <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
        {header}
        <div className="flex flex-col items-start gap-3 rounded-panel border border-line bg-panel p-6" data-testid="abandoned-carts-not-in-plan">
          <h2 className="font-headline text-headline-sm text-fg">Os carrinhos abandonados não estão no seu plano</h2>
          <p className="font-body text-body-md text-fg-muted">Para liberar, escolha um plano que inclua esse recurso em Assinatura.</p>
          <Link className={buttonClassName({ variant: "secondary" })} href="/painel/assinatura">
            Ver planos
          </Link>
        </div>
      </div>
    );
  }

  const now = new Date();
  const records = await listAbandonedCartRecords(tenant.id);
  const summary = summarize(records, now, period);
  const abandoned = listAbandoned(records, now, period);

  const rows: AbandonedCartRowData[] = await Promise.all(
    abandoned.map(async (record) => {
      const { resumeUrl, forgetUrl } = await buildCartLinks(tenant.id, tenant.slug, record.id);
      return {
        id: record.id,
        email: record.contactEmail,
        phone: record.contactPhone,
        itemsSummary: summarizeItems(record.items),
        totalLabel: formatReais(record.total),
        whenLabel: formatBrasilia(record.updatedAt),
        remindedLabel: record.remindedAt ? formatBrasilia(record.remindedAt, "date") : null,
        message: buildReminderMessage({ storeName: tenant.name, resumeUrl, forgetUrl }),
      };
    }),
  );

  const rate = summary.recoveryRate === null ? "—" : `${Math.round(summary.recoveryRate * 100)}%`;
  const indicators: { label: string; value: string; hint?: string; testId: string }[] = [
    { label: "Valor em risco", value: formatReais(summary.valueAtRisk), hint: "Soma dos carrinhos abandonados", testId: "abandoned-kpi-risk" },
    { label: "Carrinhos abandonados", value: String(summary.abandonedCount), testId: "abandoned-kpi-count" },
    { label: "Recuperados", value: String(summary.recoveredCount), hint: summary.recoveredCount > 0 ? formatReais(summary.recoveredValue) : "Viraram pedido depois do lembrete", testId: "abandoned-kpi-recovered" },
    {
      label: "Taxa de recuperação",
      value: rate,
      hint: summary.recoveryRate === null ? "Aparece depois do primeiro lembrete" : `${summary.recoveredCount} de ${summary.remindedCount} lembrados`,
      testId: "abandoned-kpi-rate",
    },
  ];

  return (
    <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
      {header}

      <nav aria-label="Período" className="flex flex-wrap items-center gap-2">
        {PERIOD_OPTIONS.map((days) => (
          <Link
            aria-current={days === period ? "page" : undefined}
            className={buttonClassName({ variant: days === period ? "primary" : "secondary" })}
            href={days === DEFAULT_PERIOD ? "/painel/carrinhos-abandonados" : `/painel/carrinhos-abandonados?periodo=${days}`}
            key={days}
          >
            Últimos {days} dias
          </Link>
        ))}
      </nav>

      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {indicators.map((item) => (
          <div className="flex flex-col gap-1 rounded-panel border border-line bg-panel p-4" data-testid={item.testId} key={item.label}>
            <dt className="font-label text-label-md text-fg-muted">{item.label}</dt>
            <dd className="font-headline text-headline-md text-fg" data-testid={`${item.testId}-value`}>
              {item.value}
            </dd>
            {item.hint ? <dd className="font-body text-body-sm text-fg-muted">{item.hint}</dd> : null}
          </div>
        ))}
      </dl>

      {rows.length === 0 ? (
        <PanelEmptyState
          description="Quando alguém deixar o carrinho com o aceite marcado e não terminar a compra, aparece aqui depois de 1 hora."
          icon="hourglass_top"
          title="Nenhum carrinho abandonado neste período"
        />
      ) : (
        <ul aria-label="Carrinhos abandonados" className="flex flex-col gap-3">
          {rows.map((row) => (
            <AbandonedCartRow canAct={canAct === true} key={row.id} row={row} />
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-1 rounded-panel border border-line bg-raised p-4 font-body text-body-sm text-fg-muted">
        <p>
          Privacidade: só guardamos o carrinho de quem marcou o aceite. Os dados são apagados {RETENTION_DAYS} dias depois da última atividade, na hora em que o carrinho vira
          pedido (o contato) ou quando o cliente pede, pelo link da mensagem.
        </p>
        <p>Lembrete automático por e-mail: ainda não disponível. Depende da configuração do envio de e-mails da plataforma.</p>
      </div>
    </div>
  );
}
