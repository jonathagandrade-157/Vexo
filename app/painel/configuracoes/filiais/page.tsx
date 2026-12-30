import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { BranchForm, MemberBranchesForm, RegisterForm } from "@/components/painel/sales-team/team-forms";
import { formatCents } from "@/features/finance/finance-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getBranchOverview, listTeamMembers } from "@/features/sales-team/sales-team-data";
import { ROLE_LABELS, validPeriod } from "@/features/sales-team/sales-team-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { brasiliaDateISO } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Filiais e caixas — Only Seller" };

const money = (v: number) => formatCents(Math.round(v * 100));

/**
 * Filiais, caixas e acesso da equipe por filial (JON-194). Ver exige
 * `branches.view`; criar, renomear e definir acesso, `branches.manage`.
 */
export default async function FiliaisPage({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "branches.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "branches.manage" }),
  ]);
  if (!canView) return <PanelEmptyState description="Sua função não vê a visão por filial." icon="lock" title="Sem permissão" />;
  const params = await searchParams;
  const today = brasiliaDateISO();
  const period = validPeriod(params.de, params.ate, today);
  const [overview, team] = await Promise.all([getBranchOverview(supabase, tenant.id, period.from, period.to), canManage ? listTeamMembers(supabase, tenant.id) : Promise.resolve([])]);
  const branches = overview ?? [];

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/configuracoes">
          ← Configurações
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Filiais e caixas</h1>
        <p className="font-body text-body-md text-on-surface-variant">
          Cada filial tem o próprio depósito e seus caixas; cada caixa abre e fecha sozinho. A venda no balcão baixa primeiro o estoque da filial do caixa.
        </p>
      </div>

      <form className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Vendas de</span>
          <input className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface" defaultValue={period.from} name="de" type="date" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">até</span>
          <input className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface" defaultValue={period.to} name="ate" type="date" />
        </label>
        <button className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md text-on-surface hover:border-primary/50" type="submit">
          Filtrar
        </button>
      </form>

      <ul className="grid gap-4 lg:grid-cols-2" data-testid="branches-overview">
        {branches.map((b) => (
          <li className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4" data-testid="branch-card" key={b.branchId}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="font-headline text-headline-sm text-on-surface">{b.name}</h2>
                <p className="font-body text-body-sm text-on-surface-variant">
                  {b.isDefault ? "Filial principal" : b.isActive ? "Filial" : "Filial desativada"} · {b.openRegisters} caixa(s) aberto(s)
                </p>
              </div>
              <div className="text-right">
                <p className="font-headline text-headline-sm text-on-surface" data-testid="branch-sales-total">
                  {money(b.salesTotal)}
                </p>
                <p className="font-body text-body-sm text-on-surface-variant">{b.sales} venda(s) no balcão</p>
              </div>
            </div>
            {b.pickupsToDeliver > 0 || b.pickupsToSend > 0 ? (
              <p className="font-body text-body-sm text-on-surface">
                <Link className="text-primary underline" href="/painel/pdv/retiradas">
                  {b.pickupsToDeliver} retirada(s) para entregar · {b.pickupsToSend} para enviar
                </Link>
              </p>
            ) : null}
            <div className="flex flex-col gap-2">
              <h3 className="font-label text-label-lg text-on-surface">Caixas</h3>
              <ul className="flex flex-col gap-2">
                {b.registers.map((r) => (
                  <li className="flex flex-col gap-1" key={r.id}>
                    <p className="font-body text-body-sm text-on-surface">
                      {r.name} · {!r.isActive ? "desativado" : r.openSession ? `aberto${r.openSession.openedByName ? ` por ${r.openSession.openedByName}` : ""}` : "fechado"}
                    </p>
                    {canManage ? <RegisterForm branchId={b.branchId} register={{ id: r.id, name: r.name, isActive: r.isActive, open: Boolean(r.openSession) }} /> : null}
                  </li>
                ))}
              </ul>
              {canManage ? <RegisterForm branchId={b.branchId} /> : null}
            </div>
            {canManage ? <BranchForm branch={{ id: b.branchId, name: b.name, isActive: b.isActive, isDefault: b.isDefault }} /> : null}
          </li>
        ))}
      </ul>

      {canManage ? (
        <section aria-labelledby="nova-filial" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
          <h2 className="font-headline text-headline-sm text-on-surface" id="nova-filial">
            Nova filial
          </h2>
          <BranchForm />
        </section>
      ) : null}

      {canManage && branches.length > 1 ? (
        <section aria-labelledby="acesso" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
          <h2 className="font-headline text-headline-sm text-on-surface" id="acesso">
            Acesso da equipe por filial
          </h2>
          <p className="font-body text-body-sm text-on-surface-variant">Dono e administradores atuam em todas. Os demais, nas filiais marcadas (nenhuma marcada = todas).</p>
          <ul className="flex flex-col gap-4">
            {team
              .filter((m) => m.role !== "OWNER" && m.role !== "ADMIN")
              .map((m) => (
                <li className="flex flex-col gap-2 border-t border-outline-variant/20 pt-3" key={m.userId}>
                  <p className="font-label text-label-md text-on-surface">
                    {m.name} · {ROLE_LABELS[m.role] ?? m.role}
                  </p>
                  <MemberBranchesForm branches={branches.filter((b) => b.isActive).map((b) => ({ id: b.branchId, name: b.name }))} member={m} />
                </li>
              ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
