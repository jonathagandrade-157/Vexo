import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ModuleTabs } from "@/components/painel/module-tabs";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { buttonClassName } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { CatalogFeedReadError, feedStoreBaseUrl, isCatalogFeedEnabled, summarizeCatalogFeed, type CatalogFeedSummary } from "@/features/catalog-feed/data";
import { FEED_PAGE_SIZE } from "@/features/catalog-feed/feed";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Google e Instagram" };

const GOOGLE_STEPS = [
  "No Google Merchant Center, abra Produtos e depois Fontes de dados.",
  "Escolha Adicionar fonte de dados e, como forma de envio, Arquivo.",
  "Selecione Busca programada, cole o link acima e escolha buscar todo dia.",
  "Na primeira leitura, confira os avisos do Google. Produto sem foto ou sem preço não entra no arquivo.",
];

const META_STEPS = [
  "No Gerenciador de Comércio da Meta (Commerce Manager), abra o seu catálogo e depois Fontes de dados.",
  "Escolha Adicionar itens e depois Feed de dados.",
  "Selecione Usar um link programado, cole o link acima e escolha atualizar todo dia.",
  "O mesmo arquivo serve para o Instagram e para o Facebook.",
];

/**
 * Catálogo para Google e Instagram: o lojista copia UM link e cola no Google Merchant Center e no Commerce Manager da Meta.
 * A plataforma não conecta conta nenhuma nem publica nada por ele. O arquivo só tem o que a vitrine já mostra.
 */
export default async function GoogleInstagramPage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const supabase = await createSupabaseServerClient();
  const { data: canView } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "sales_channels.view" });

  const header = (
    <div className="flex flex-col gap-2">
      <h1 className="font-headline text-headline-md text-fg">Google e Instagram</h1>
      <p className="font-body text-body-sm text-fg-muted">
        Mostre os seus produtos no Google e venda pelo Instagram e pelo Facebook sem cadastrar tudo de novo: você copia um link e cola lá.
      </p>
    </div>
  );

  if (!canView) {
    return (
      <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
        {header}
        <PanelEmptyState description="Sua função não tem acesso aos canais de venda." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  if (!(await isCatalogFeedEnabled(tenant.id))) {
    return (
      <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
        {header}
        <ModuleTabs active="google" set="marketplaces" />
        <div className="flex flex-col items-start gap-3 rounded-panel border border-line bg-panel p-6" data-testid="catalog-feed-not-in-plan">
          <h2 className="font-headline text-headline-sm text-fg">O catálogo para Google e Instagram não está no seu plano</h2>
          <p className="font-body text-body-md text-fg-muted">Para liberar, escolha um plano que inclua esse recurso em Assinatura.</p>
          <Link className={buttonClassName({ variant: "secondary" })} href="/painel/assinatura">
            Ver planos
          </Link>
        </div>
      </div>
    );
  }

  const baseUrl = await feedStoreBaseUrl(tenant.id, tenant.slug);
  let summary: CatalogFeedSummary | null;
  try {
    summary = await summarizeCatalogFeed(tenant.id, baseUrl);
  } catch (error) {
    // Leitura falhou: a tela diz que não conseguiu contar, em vez de mostrar "0 produtos" como se a loja estivesse vazia.
    if (!(error instanceof CatalogFeedReadError)) throw error;
    summary = null;
  }
  const feedUrl = `${baseUrl}/catalogo.xml`;
  const extraPages = Array.from({ length: Math.max(0, (summary?.pageCount ?? 1) - 1) }, (_, index) => index + 2);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      {header}
      <ModuleTabs active="google" set="marketplaces" />

      <section aria-labelledby="catalog-count" className="flex flex-col gap-2 rounded-panel border border-line bg-panel p-6" data-testid="catalog-feed-summary">
        <h2 className="sr-only" id="catalog-count">
          Produtos no catálogo
        </h2>
        {summary === null ? (
          <div className="flex flex-col gap-1" data-testid="catalog-feed-error" role="alert">
            <p className="font-headline text-headline-sm text-fg">Não conseguimos contar os produtos do catálogo agora</p>
            <p className="font-body text-body-md text-fg-muted">
              Recarregue a página em alguns minutos. Enquanto isso, o Google e a Meta continuam com os produtos que já tinham.
            </p>
          </div>
        ) : (
          <>
            <p className="font-headline text-headline-sm text-fg" data-testid="catalog-feed-count">
              {summary.items === 1 ? "1 produto no catálogo" : `${summary.items} produtos no catálogo`}
            </p>
            {summary.pending > 0 ? (
              <p className="font-body text-body-md text-fg-muted" data-testid="catalog-feed-pending">
                {summary.pending === 1 ? "1 sem foto ou sem preço" : `${summary.pending} sem foto ou sem preço`}{" "}
                <Link className="font-label text-label-md text-accent-fg underline-offset-2 hover:underline" href="/painel/produtos">
                  (corrigir)
                </Link>
              </p>
            ) : (
              <p className="font-body text-body-md text-fg-muted" data-testid="catalog-feed-pending">
                Todos os produtos ativos têm foto e preço.
              </p>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="catalog-link" className="flex flex-col gap-3 rounded-panel border border-line bg-panel p-6">
        <h2 className="font-headline text-headline-sm text-fg" id="catalog-link">
          Link do catálogo
        </h2>
        <p className="break-all rounded-lg border border-line bg-raised px-3 py-2 font-mono text-body-sm text-fg" data-testid="catalog-feed-url">
          {feedUrl}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <CopyButton data-testid="catalog-feed-copy" label="Copiar link" value={feedUrl} variant="primary" />
          <a className={buttonClassName({ variant: "secondary" })} data-testid="catalog-feed-open" href={feedUrl} rel="noreferrer" target="_blank">
            Abrir o arquivo
          </a>
        </div>
        {extraPages.length > 0 ? (
          <div className="flex flex-col gap-1" data-testid="catalog-feed-extra-pages">
            <p className="font-body text-body-sm text-fg-muted">
              A sua loja tem mais de {FEED_PAGE_SIZE} produtos, então o catálogo vem em mais de um arquivo. Cadastre cada link como uma fonte de dados:
            </p>
            <ul className="flex flex-col gap-1">
              {extraPages.map((page) => (
                <li className="break-all font-mono text-body-sm text-fg" key={page}>
                  {feedUrl}?pagina={page}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="font-body text-body-sm text-fg-muted">
          O arquivo só tem o que a sua loja já mostra: produtos ativos, foto, preço, promoção e se tem ou não no estoque. Custo e quantidade exata não saem.
          Mudanças nos produtos chegam ao arquivo em até 1 hora.
        </p>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <StepsCard steps={GOOGLE_STEPS} testId="catalog-feed-google" title="Google Merchant Center" />
        <StepsCard steps={META_STEPS} testId="catalog-feed-meta" title="Instagram e Facebook (Meta)" />
      </div>
      <p className="font-body text-body-sm text-fg-muted">Você mesmo cola o link no Google e na Meta: não pedimos acesso às suas contas nem publicamos nada por você.</p>
    </div>
  );
}

function StepsCard({ title, steps, testId }: { title: string; steps: string[]; testId: string }) {
  return (
    <section className="flex flex-col gap-3 rounded-panel border border-line bg-panel p-6" data-testid={testId}>
      <h2 className="font-headline text-headline-sm text-fg">{title}</h2>
      <ol className="flex list-decimal flex-col gap-2 pl-5 font-body text-body-md text-fg-muted marker:text-fg">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </section>
  );
}
