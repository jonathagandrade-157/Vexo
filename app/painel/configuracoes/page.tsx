import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { StoreAddressForm } from "@/components/painel/store-address-form";
import { LogoutButton } from "@/components/painel/logout-button";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { StoreProfileForm } from "./store-profile-form";
import { Icon } from "@/components/ui/icon";

export const metadata: Metadata = {
  title: "Configurações — Only Seller",
};

/**
 * Recria a seção "Minha Loja" de `vexo_configura_es_gerais_desktop`
 * (Stitch) — só os 6 campos da Etapa 4 (arquitetura §11 Etapa 5). A
 * seção "Minha Conta" (editar nome/e-mail pessoal, trocar senha, 2FA) do
 * mesmo mockup fica de fora desta etapa — não está entre os dados
 * criados na Etapa 4 e não foi pedida explicitamente.
 *
 * `canEdit` é decidido no SERVIDOR via o wrapper `public.has_permission`
 * (RLS continua sendo a autoridade final) — quem não tem `settings.update`
 * vê os campos, mas sem formulário editável, nunca só escondido no client.
 */
export default async function ConfiguracoesPage() {
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const [{ data: canEdit }, commercialContext, { data: addressRow }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "settings.update" }),
    getTenantCommercialContext(tenant.id),
    supabase
      .from("tenants")
      .select("address_zip, address_street, address_number, address_complement, address_neighborhood, address_city, address_state")
      .eq("id", tenant.id)
      .maybeSingle(),
  ]);
  const hasShipping = hasFeature(commercialContext, "shipping");

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Configurações</h1>
        <p className="mt-2 font-body text-body-sm text-on-surface-variant">
          Dados da sua loja, coletados na configuração inicial.
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <Link
          className="flex w-fit items-center gap-2 rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/configuracoes/seguranca"
        >
          <Icon name="lock" size={20} className="text-primary" />
          Segurança da conta
        </Link>
        <Link
          className="flex w-fit items-center gap-2 rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/configuracoes/pedidos"
        >
          <Icon name="receipt_long" size={20} className="text-primary" />
          Pedidos
        </Link>
        <Link
          className="flex w-fit items-center gap-2 rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/configuracoes/pagamentos"
        >
          <Icon name="account_balance_wallet" size={20} className="text-primary" />
          Pagamentos
        </Link>
        <Link
          className="flex w-fit items-center gap-2 rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/configuracoes/entrega"
        >
          <Icon name="local_shipping" size={20} className="text-primary" />
          Entrega
          {hasShipping ? null : (
            <span title="Disponível em planos superiores">
              <Icon className="text-on-surface-variant" label="Disponível em planos superiores" name="lock" size={16} />
            </span>
          )}
        </Link>
        <Link
          className="flex w-fit items-center gap-2 rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/configuracoes/dominio"
        >
          <Icon name="language" size={20} className="text-primary" />
          Domínio
        </Link>
        <Link
          className="flex w-fit items-center gap-2 rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/configuracoes/erp"
        >
          <Icon name="hub" size={20} className="text-primary" />
          Sistema de gestão
        </Link>
        <Link
          className="flex w-fit items-center gap-2 rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          data-testid="settings-branches-link"
          href="/painel/configuracoes/filiais"
        >
          <Icon name="store" size={20} className="text-primary" />
          Filiais e caixas
        </Link>
      </div>

      <div className="flex flex-col gap-3">
        <StoreProfileForm
          canEdit={Boolean(canEdit)}
          defaultValues={{
            storeName: tenant.name,
            segment: tenant.segment ?? "",
            description: tenant.description ?? "",
            instagram: tenant.instagram_handle ?? "",
            email: tenant.contact_email ?? "",
          }}
        />
        <div className="ml-auto w-full max-w-[220px] md:hidden">
          <LogoutButton variant="settings" />
        </div>
      </div>

      <StoreAddressForm
        canEdit={Boolean(canEdit)}
        defaultValues={{
          zip: addressRow?.address_zip ?? "",
          street: addressRow?.address_street ?? "",
          number: addressRow?.address_number ?? "",
          complement: addressRow?.address_complement ?? "",
          neighborhood: addressRow?.address_neighborhood ?? "",
          city: addressRow?.address_city ?? "",
          state: addressRow?.address_state ?? "",
        }}
      />
    </div>
  );
}
