import type { Metadata } from "next";
import Link from "next/link";

import { MasterFilterChip, MasterSearchForm } from "@/components/master/list-controls";
import { DomainMasterActions } from "@/components/master/domain-master-actions";
import { StatusBadge } from "@/components/ui/status-badge";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { listMasterDomains, vercelCredentialConfigured } from "@/features/master/domains-data";
import { canConnectToVercel, MASTER_DOMAIN_FILTERS, masterDomainState, type MasterDomainStateKey } from "@/features/master/domains-view";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Domínios — Only Seller Master" };

const STATE_LABELS: Record<MasterDomainStateKey, string> = {
  awaiting_dns: "Aguardando DNS",
  verifying_ownership: "Verificando posse",
  not_connected: "Não conectado à Vercel",
  awaiting_pointing: "Aguardando apontamento",
  issuing_certificate: "Emitindo certificado",
  live: "No ar",
  error: "Com erro",
  unknown: "Sem resposta da Vercel",
};

interface PageProps {
  searchParams: Promise<{ estado?: string | string[]; q?: string | string[]; page?: string | string[] }>;
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

function href(params: { estado?: string; q?: string; page?: number }) {
  const search = new URLSearchParams();
  if (params.estado) search.set("estado", params.estado);
  if (params.q) search.set("q", params.q);
  if (params.page && params.page > 1) search.set("page", String(params.page));
  const text = search.toString();
  return text ? `/master/dominios?${text}` : "/master/dominios";
}

/**
 * Parte H — domínios próprios de todas as lojas, com o estado de cada um e "Verificar de novo" (só MASTER). A credencial da
 * Vercel aparece só como configurada ou não: o valor nunca sai do servidor.
 */
export default async function MasterDomainsPage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const estadoParam = first(raw.estado);
  const estado = (MASTER_DOMAIN_FILTERS as readonly string[]).includes(estadoParam ?? "") ? (estadoParam as MasterDomainStateKey) : undefined;
  const q = first(raw.q)?.slice(0, 100);
  const pageNumber = Number(first(raw.page));
  const now = new Date();

  const [admin, list] = await Promise.all([getCurrentPlatformAdmin(), listMasterDomains({ q, state: estado, page: Number.isFinite(pageNumber) && pageNumber > 0 ? Math.floor(pageNumber) : 1, now })]);
  const canAct = admin?.role === "MASTER";
  const configured = vercelCredentialConfigured();
  const currentPage = Math.min(Math.max(1, Math.floor(pageNumber) || 1), list.pageCount);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Domínios</h1>
        <p className="mt-1 font-body text-body-md text-on-surface-variant">Domínios próprios de todas as lojas, com o estado de cada um.</p>
      </div>

      <section aria-labelledby="vercel-credential" className="flex flex-col gap-1 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="vercel-credential">
        <h2 className="font-label text-label-md text-on-surface" id="vercel-credential">
          Conexão automática com a Vercel
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge badge={configured ? "configured" : "not-configured"} tone={configured ? "success" : "warning"}>
            {configured ? "Configurada" : "Não configurada"}
          </StatusBadge>
          <p className="font-body text-body-sm text-on-surface-variant">
            {configured
              ? "Este ambiente consegue registrar e consultar domínios na Vercel."
              : "Sem a credencial, as lojas só confirmam a posse do domínio; a conexão fica para a equipe. O valor da credencial nunca aparece aqui."}
          </p>
        </div>
      </section>

      <div className="flex flex-col gap-3">
        <MasterSearchForm action="/master/dominios" clearHref={q ? href({ estado }) : null} defaultValue={q ?? ""} hidden={{ estado }} placeholder="Buscar por domínio ou nome da loja…" />
        <nav aria-label="Filtrar por estado" className="flex flex-wrap gap-2">
          <MasterFilterChip active={!estado} href={href({ q })} testId="domain-filter-all">
            Todos ({Object.values(list.counts).reduce((sum, n) => sum + n, 0)})
          </MasterFilterChip>
          {MASTER_DOMAIN_FILTERS.filter((key) => list.counts[key] > 0 || key === estado).map((key) => (
            <MasterFilterChip active={estado === key} href={href({ estado: key, q })} key={key} testId={`domain-filter-${key}`}>
              {STATE_LABELS[key]} ({list.counts[key]})
            </MasterFilterChip>
          ))}
        </nav>
      </div>

      {list.rows.length === 0 ? (
        <p className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6 font-body text-body-md text-on-surface-variant" data-testid="master-domains-empty">
          Nenhum domínio próprio encontrado.
        </p>
      ) : (
        <ul className="divide-y divide-surface-container-highest/50 overflow-hidden rounded-xl border border-surface-container-highest bg-surface-container-lowest" data-testid="master-domains-list">
          {list.rows.map((row) => {
            const state = masterDomainState(row, now);
            return (
              <li className="grid gap-3 p-5 md:grid-cols-12 md:items-center" data-domain={row.domain} data-state={state.key} data-testid="master-domain-row" key={row.id}>
                <div className="flex flex-col gap-1 md:col-span-4">
                  <p className="break-all font-label text-label-md text-on-surface">{row.domain}</p>
                  <Link className="font-body text-body-sm text-on-surface-variant underline" href={`/master/lojas/${row.tenantId}`}>
                    {row.storeName}
                  </Link>
                </div>
                <div className="flex flex-col items-start gap-1 md:col-span-4">
                  <StatusBadge badge={state.key} tone={state.tone}>
                    {state.label}
                  </StatusBadge>
                  <p className="font-body text-body-sm text-on-surface-variant">{state.reason}</p>
                </div>
                <p className="font-body text-body-sm text-on-surface-variant md:col-span-2" data-testid="master-domain-checked">
                  {row.vercelLastCheckedAt ? `Conferido em ${formatBrasilia(row.vercelLastCheckedAt)}` : "Ainda não conferido na Vercel"}
                </p>
                <div className="md:col-span-2 md:justify-self-end">
                  {canAct ? <DomainMasterActions canConnect={canConnectToVercel(row) && configured} domain={row.domain} domainId={row.id} verifyLabel="Verificar de novo" /> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {list.pageCount > 1 ? (
        <nav aria-label="Páginas" className="flex items-center justify-between font-body text-body-sm text-on-surface-variant">
          {currentPage > 1 ? <Link href={href({ estado, q, page: currentPage - 1 })}>Anterior</Link> : <span />}
          <span>
            Página {currentPage} de {list.pageCount}
          </span>
          {currentPage < list.pageCount ? <Link href={href({ estado, q, page: currentPage + 1 })}>Próxima</Link> : <span />}
        </nav>
      ) : null}
    </div>
  );
}
