import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { DomainSettingsForm } from "@/components/painel/domain-settings-form";
import { ModuleTabs } from "@/components/painel/module-tabs";
import { buttonClassName } from "@/components/ui/button";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { listTenantDomains } from "@/features/settings/domain-actions";
import { isCustomDomainAllowed } from "@/features/settings/domain-plan";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Domínio" };

/** Conferência automática mais curta só nos serviços descartáveis de teste (nunca em produção). */
function pollScale(): number {
  const scale = process.env.E2E_ISOLATED_SUPABASE === "1" ? Number(process.env.E2E_DOMAIN_POLL_SCALE) : NaN;
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/**
 * Domínio próprio em linguagem de lojista: cadastrar, copiar os registros, acompanhar até ficar no ar. Recurso do plano
 * (`custom_domain`): sem ele a tela explica o que é e como liberar, em vez de um formulário que não funciona.
 */
export default async function DominioSettingsPage() {
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const [{ data: canEdit }, domains, allowed] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "settings.update" }),
    listTenantDomains(tenant.id),
    isCustomDomainAllowed(tenant.id),
  ]);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-fg-muted hover:text-accent-fg" href="/painel/configuracoes">
          ← Configurações
        </Link>
        <h1 className="font-headline text-headline-md text-fg">Domínio</h1>
        <p className="font-body text-body-sm text-fg-muted">Coloque a sua loja no seu próprio endereço, como minhaloja.com.br.</p>
      </div>
      <ModuleTabs active="dominio" set="lojaVirtual" />

      {allowed ? (
        <DomainSettingsForm canEdit={Boolean(canEdit)} domains={domains} pollScale={pollScale()} />
      ) : (
        <div className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-5" data-testid="domain-not-in-plan">
          <h2 className="font-headline text-headline-sm text-fg">Domínio próprio não está no seu plano</h2>
          <p className="font-body text-body-md text-fg-muted">
            Com um domínio próprio a sua loja abre em minhaloja.com.br, em vez do endereço padrão que já vem com a sua loja. Você compra o domínio no lugar que preferir e aqui só copia alguns registros.
          </p>
          <p className="font-body text-body-md text-fg-muted">Para liberar, escolha um plano que inclua domínio próprio em Assinatura.</p>
          <div>
            <Link className={buttonClassName({ variant: "primary" })} data-testid="domain-see-plans" href="/painel/assinatura">
              Ver planos
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
