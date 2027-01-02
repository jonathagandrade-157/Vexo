import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ModuleTabs } from "@/components/painel/module-tabs";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { PriceCalculator } from "@/components/painel/margin/price-calculator";
import { buttonClassName } from "@/components/ui/button";
import { isPriceCalculatorEnabled, loadCalculatorProduct, loadCalculatorRules } from "@/features/margin/calculator-data";
import { CHANNEL_LABELS, type MarginChannel } from "@/features/margin/margin-schema";
import { initialChannel, type RuleInput } from "@/features/margin/price-calculator-model";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { formatBrasilia } from "@/lib/date/brasilia";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Calculadora de preço" };

/** Site e balcão sempre; marketplaces de referência sempre; TikTok Shop só quando a loja já cadastrou regra dele. */
const ALWAYS: readonly MarginChannel[] = ["site", "pos", "mercadolivre", "shopee"];

/**
 * Calculadora de preço e lucro por canal (JON-273 B). Só leitura: usa o custo médio do estoque e as regras de taxa que a loja
 * já cadastrou em Margem, ambos por RLS da loja da sessão. A conta roda no navegador e nada é gravado no servidor.
 * Ver exige `margin.view` (a mesma permissão de Margem) e o recurso `price_calculator` no plano.
 */
export default async function CalculadoraPage({ searchParams }: { searchParams: Promise<{ produto?: string; variante?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const { data: canView } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "margin.view" });

  const header = (
    <div className="flex flex-col gap-2">
      <Link className="w-fit font-label text-label-sm text-fg-muted hover:text-accent-fg" href="/painel/financeiro">
        ← Financeiro
      </Link>
      <h1 className="font-headline text-headline-md text-fg">Calculadora de preço</h1>
      <p className="max-w-3xl font-body text-body-sm text-fg-muted">
        Descubra quanto sobra em cada venda, ou qual preço cobrar para chegar à margem que você quer, antes de anunciar. Usa o custo do seu estoque e as taxas que você
        cadastrou em Margem.
      </p>
    </div>
  );

  if (!canView) {
    return (
      <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
        {header}
        <PanelEmptyState description="Sua função não tem acesso à margem desta loja." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  if (!(await isPriceCalculatorEnabled(tenant.id))) {
    return (
      <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
        {header}
        <ModuleTabs active="calculadora" set="financeiro" />
        <div className="flex flex-col items-start gap-3 rounded-panel border border-line bg-panel p-6" data-testid="price-calculator-not-in-plan">
          <h2 className="font-headline text-headline-sm text-fg">A calculadora de preço não está no seu plano</h2>
          <p className="font-body text-body-md text-fg-muted">Para liberar, escolha um plano que inclua esse recurso em Assinatura.</p>
          <Link className={buttonClassName({ variant: "secondary" })} href="/painel/assinatura">
            Ver planos
          </Link>
        </div>
      </div>
    );
  }

  const params = await searchParams;
  const [rules, initialProduct] = await Promise.all([
    loadCalculatorRules(tenant.id),
    typeof params.produto === "string" ? loadCalculatorProduct(tenant.id, params.produto, typeof params.variante === "string" ? params.variante : null) : Promise.resolve(null),
  ]);
  const byChannel = new Map(rules.map((rule) => [rule.channel, rule]));
  const keys = [...ALWAYS, ...(byChannel.has("tiktokshop") ? (["tiktokshop"] as const) : [])];
  const channels = keys.map((key) => {
    const rule = byChannel.get(key);
    const input: RuleInput | null = rule ?? null;
    return initialChannel(key, CHANNEL_LABELS[key], input, (iso) => formatBrasilia(iso, "date"));
  });

  return (
    <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
      {header}
      <ModuleTabs active="calculadora" set="financeiro" />
      <PriceCalculator channels={channels} initialProduct={initialProduct} marginHref="/painel/financeiro/margem" tenantId={tenant.id} />
    </div>
  );
}
