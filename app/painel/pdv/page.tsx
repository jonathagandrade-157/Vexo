import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { CashSessionSummaryList, CloseCashSessionForm, OpenCashSessionForm } from "@/components/painel/pdv/cash-session-forms";
import { PdvTerminal } from "@/components/painel/pdv/pdv-terminal";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getCashSessionSummary, listPosSales } from "@/features/pos/data";
import { getMyRegisters, listBranches, listTeamMembers, type PdvRegister } from "@/features/sales-team/sales-team-data";
import { formatCents, POS_PAYMENT_LABELS } from "@/features/pos/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "PDV de balcão — Only Seller" };

function formatDateTime(value: string) {
  return formatBrasilia(value, "dateTime");
}

/**
 * JON-194: vários caixas por loja. Quem abriu um caixa cai nele; quem não
 * abriu escolhe (aberto por outra pessoa ou fechado, para abrir). Loja com
 * um caixa só segue como antes, sem tela de escolha.
 */
function pickRegister(registers: PdvRegister[], requested: string | undefined): PdvRegister | null {
  if (requested) return registers.find((r) => r.registerId === requested) ?? null;
  const mine = registers.find((r) => r.mine);
  if (mine) return mine;
  return registers.length === 1 ? registers[0]! : null;
}

export default async function PdvPage({ searchParams }: { searchParams: Promise<{ caixa?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "pos.operate" });

  const header = (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">PDV de balcão</h1>
        <p className="mt-1 font-body text-body-md text-on-surface-variant">
          Venda presencial com o catálogo e o estoque da loja. O comprovante emitido aqui não tem valor fiscal.
        </p>
      </div>
      {canOperate ? (
        <div className="flex flex-wrap gap-2">
          <Link
            className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
            data-testid="pdv-quotes"
            href="/painel/pdv/orcamentos"
          >
            Orçamentos
          </Link>
          <Link
            className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
            data-testid="pdv-pickups"
            href="/painel/pdv/retiradas"
          >
            Retiradas
          </Link>
          <Link
            className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
            data-testid="pdv-commissions"
            href="/painel/pdv/comissoes"
          >
            Comissões
          </Link>
          <Link
            className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
            data-testid="pdv-after-sales"
            href="/painel/pdv/atendimento"
          >
            Trocas e devoluções
          </Link>
          <Link
            className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
            href="/painel/pdv/vendas"
          >
            Histórico de vendas e caixas
          </Link>
        </div>
      ) : null}
    </div>
  );

  if (!canOperate) {
    return (
      <div className="flex flex-col gap-8">
        {header}
        <PanelEmptyState description="Sua função não tem acesso ao PDV de balcão." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  const params = await searchParams;
  const [registers, branches, team, { data: auth }] = await Promise.all([
    getMyRegisters(supabase, tenant.id),
    listBranches(supabase, tenant.id),
    listTeamMembers(supabase, tenant.id),
    supabase.auth.getUser(),
  ]);
  const selected = pickRegister(registers, params.caixa);
  const switcher =
    registers.length > 1 ? (
      <nav aria-label="Caixas" className="flex flex-wrap gap-2" data-testid="pdv-register-list">
        {registers.map((r) => (
          <Link
            className={`rounded-lg border px-3 py-2 font-label text-label-md ${
              selected?.registerId === r.registerId ? "border-primary bg-primary/10 text-on-surface" : "border-outline-variant/50 text-on-surface-variant hover:border-primary/50"
            }`}
            data-testid="pdv-register-option"
            href={`/painel/pdv?caixa=${r.registerId}`}
            key={r.registerId}
          >
            {r.branchName} · {r.registerName}
            <span className="ml-2 font-body text-body-sm">{r.sessionId ? `aberto${r.openedByName ? ` por ${r.openedByName}` : ""}` : "fechado"}</span>
          </Link>
        ))}
      </nav>
    ) : null;

  if (registers.length === 0) {
    return (
      <div className="flex flex-col gap-8">
        {header}
        <PanelEmptyState description="Você não está em nenhuma filial com caixa ativo. Peça ao dono da loja para liberar seu acesso." icon="lock" title="Nenhum caixa disponível" />
      </div>
    );
  }

  if (!selected) {
    return (
      <div className="flex flex-col gap-8">
        {header}
        <p className="font-body text-body-md text-on-surface-variant">Escolha o caixa em que você vai trabalhar.</p>
        {switcher}
      </div>
    );
  }

  const session = selected.sessionId ? await getCashSessionSummary(supabase, tenant.id, selected.sessionId) : null;
  const registerLabel = registers.length > 1 ? `${selected.branchName} · ${selected.registerName}` : null;
  if (!session) {
    return (
      <div className="flex flex-col gap-8">
        {header}
        {switcher}
        <p className="font-body text-body-md text-on-surface-variant">
          {registerLabel ? `O ${registerLabel} está fechado.` : "O caixa está fechado."} Abra o caixa para começar a vender.
        </p>
        <OpenCashSessionForm registerId={selected.registerId} registerLabel={registerLabel} />
      </div>
    );
  }

  const sellers = team.filter((m) => m.canSell).map((m) => ({ id: m.userId, name: m.name }));
  const attribution = {
    salespeople: sellers,
    branches: branches.filter((b) => b.isActive).map((b) => ({ id: b.id, name: b.name })),
    currentBranchId: selected.branchId,
    defaultSalespersonId: sellers.some((p) => p.id === auth.user?.id) ? (auth.user?.id ?? null) : null,
  };

  const { sales } = await listPosSales(supabase, tenant.id, { cashSessionId: session.id, limit: 10 });

  return (
    <div className="flex flex-col gap-8">
      {header}

      {switcher}

      <p className="font-body text-body-sm text-on-surface-variant" data-testid="pdv-session-info">
        {registerLabel ? `${registerLabel} — aberto` : "Caixa aberto"} em {formatDateTime(session.openedAt)}
        {session.openedByName ? ` por ${session.openedByName}` : ""}.
      </p>

      <PdvTerminal attribution={attribution} cashSessionId={session.id} key={session.id} />

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="pdv-caixa" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
          <h2 className="font-headline text-headline-sm text-on-surface" id="pdv-caixa">
            Caixa
          </h2>
          <CashSessionSummaryList summary={session} />
          <details className="rounded-lg border border-outline-variant/30 p-3">
            <summary className="cursor-pointer font-label text-label-md text-on-surface">Fechar caixa</summary>
            <div className="mt-3">
              <CloseCashSessionForm summary={session} />
            </div>
          </details>
        </section>

        <section aria-labelledby="pdv-ultimas" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
          <h2 className="font-headline text-headline-sm text-on-surface" id="pdv-ultimas">
            Vendas deste caixa
          </h2>
          {sales.length === 0 ? (
            <p className="font-body text-body-md text-on-surface-variant">Nenhuma venda neste caixa ainda.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-outline-variant/20">
              {sales.map((sale) => (
                <li className="flex items-center justify-between gap-3 py-2" key={sale.id}>
                  <div>
                    <Link className="font-label text-label-md text-primary underline" href={`/painel/pdv/vendas/${sale.id}`}>
                      {sale.saleNumber}
                    </Link>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {formatDateTime(sale.createdAt)} · {sale.paymentMethod ? POS_PAYMENT_LABELS[sale.paymentMethod] : "—"}
                    </p>
                  </div>
                  <span className="font-label text-label-md text-on-surface">{formatCents(sale.totalCents)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
