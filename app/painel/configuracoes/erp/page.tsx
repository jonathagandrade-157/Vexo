import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ErpAuthorityTable, ErpModeForm, ErpModeHistory } from "@/components/painel/erp/erp-mode-settings";
import { getErpSettings, listErpModeChanges } from "@/features/erp/erp-data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Sistema de gestão — Only Seller" };

/**
 * Modos ERP (JON-185): quem controla catálogo, preço, estoque, fiscal e
 * financeiro. Ver exige `erp.view`; trocar exige `erp.manage` (conferido de
 * novo no banco).
 */
export default async function ErpSettingsPage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();

  const [settings, history, { data: canManage }] = await Promise.all([
    getErpSettings(tenant.id),
    listErpModeChanges(tenant.id),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "erp.manage" }),
  ]);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/configuracoes">
          ← Configurações
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Sistema de gestão (ERP)</h1>
        <p className="font-body text-body-sm text-on-surface-variant">
          Escolha se a Only Seller é o seu ERP principal ou se um ERP externo controla parte dos dados.
        </p>
      </div>

      {settings ? (
        <>
          <Link
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-outline-variant/30 bg-surface-container-low p-4 hover:border-primary/50"
            data-testid="erp-connector-link"
            href="/painel/configuracoes/erp/conector"
          >
            <span className="flex min-w-0 flex-col">
              <span className="font-label text-label-lg text-on-surface">Conector e sincronização</span>
              <span className="font-body text-body-sm text-on-surface-variant">Catálogo, vendas, saldo oficial, falhas por registro e reprocessamento.</span>
            </span>
            <span className="material-symbols-outlined text-primary" aria-hidden>
              chevron_right
            </span>
          </Link>

          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">Quem controla cada dado</h2>
            <ErpAuthorityTable settings={settings} />
            {settings.mode === "connected" && settings.authorities.stock === "erp" ? (
              <p className="font-body text-body-sm text-on-surface-variant" data-testid="erp-pending-events">
                {settings.pendingEvents === 0
                  ? "Todos os movimentos de estoque já foram confirmados pelo ERP."
                  : `${settings.pendingEvents} movimento(s) de estoque aguardando confirmação do ERP.`}
              </p>
            ) : null}
          </section>

          {canManage ? (
            <section className="flex flex-col gap-3">
              <h2 className="font-headline text-title-lg text-on-surface">Trocar modo</h2>
              <ErpModeForm settings={settings} />
            </section>
          ) : null}

          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">Histórico</h2>
            <ErpModeHistory items={history} />
          </section>
        </>
      ) : (
        <p className="font-body text-body-sm text-on-surface-variant">Você não tem permissão para ver esta configuração.</p>
      )}
    </div>
  );
}
