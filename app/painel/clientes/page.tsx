import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { CustomerForm } from "@/components/painel/sales-team/customer-form";
import { UpgradeCta } from "@/components/painel/upgrade-cta";
import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { listCustomers } from "@/features/sales-team/sales-team-data";
import { formatDocument, formatPhone } from "@/features/sales-team/sales-team-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Clientes — Only Seller" };

/**
 * Cadastro e histórico de clientes (JON-194). O plano decide se a loja tem
 * o recurso; ver exige `customers.view`; cadastrar, `customers.update` ou o
 * balcão (pos.operate); editar só `customers.update`.
 */
export default async function ClientesPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const context = await getTenantCommercialContext(tenant.id);
  if (!hasFeature(context, "customers")) return <UpgradeCta featureName="Gestão de clientes" />;

  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canUpdate }, { data: canSell }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "customers.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "customers.update" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "pos.operate" }),
  ]);
  if (!canView) return <PanelEmptyState description="Sua função não tem acesso aos clientes da loja." icon="lock" title="Sem permissão" />;

  const params = await searchParams;
  const search = (params.q ?? "").slice(0, 80);
  const customers = await listCustomers(supabase, tenant.id, search);

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div className="flex flex-col gap-1">
        <h1 className="font-headline text-headline-md text-on-surface">Clientes</h1>
        <p className="font-body text-body-md text-on-surface-variant">Cadastro único para balcão, orçamentos e loja online, com o histórico de compras de cada cliente.</p>
      </div>

      <form className="flex flex-col gap-2 sm:flex-row" role="search">
        <input
          aria-label="Buscar clientes"
          className="w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface"
          data-testid="customers-search"
          defaultValue={search}
          name="q"
          placeholder="Nome, e-mail, telefone ou CPF/CNPJ"
          type="search"
        />
        <button className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md text-on-surface hover:border-primary/50" type="submit">
          Buscar
        </button>
      </form>

      {customers.length === 0 ? (
        <PanelEmptyState
          description={search ? "Nenhum cliente corresponde à busca." : "Os clientes cadastrados no balcão, nos orçamentos ou aqui aparecem nesta lista."}
          icon="group"
          title={search ? "Nada encontrado" : "Nenhum cliente ainda"}
        />
      ) : (
        <div aria-label="Clientes" role="region" tabIndex={0} className="overflow-x-auto rounded-xl border border-surface-container-highest">
          <table className="w-full min-w-[560px] text-left" data-testid="customers-table">
            <thead className="bg-surface-container-low font-label text-label-md text-on-surface-variant">
              <tr>
                <th className="px-4 py-3">Nome</th>
                <th className="px-4 py-3">Telefone</th>
                <th className="px-4 py-3">E-mail</th>
                <th className="px-4 py-3">CPF/CNPJ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/20 font-body text-body-md text-on-surface">
              {customers.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-3">
                    <Link className="text-primary underline" data-testid="customer-link" href={`/painel/clientes/${c.id}`}>
                      {c.name}
                    </Link>
                  </td>
                  <td className="px-4 py-3">{formatPhone(c.phone) || "—"}</td>
                  <td className="break-all px-4 py-3">{c.email ?? "—"}</td>
                  <td className="px-4 py-3">{formatDocument(c.document) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canUpdate || canSell ? (
        <section aria-labelledby="novo-cliente" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
          <h2 className="font-headline text-headline-sm text-on-surface" id="novo-cliente">
            Novo cliente
          </h2>
          <CustomerForm />
        </section>
      ) : null}
    </div>
  );
}
