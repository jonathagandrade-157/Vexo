import type { Metadata } from "next";

import { TenantListView, type MasterListFilter } from "@/components/master/tenant-list-view";
import { listPlans } from "@/features/commercial/data";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { lockedUntilByEmail, lockedUntilFor } from "@/features/master/lockout-data";
import { HEALTH_BAND_LABELS, HEALTH_BAND_SLUGS, HEALTH_BANDS, healthBandFromSlug } from "@/features/master/health";
import { HEALTH_LIST_CAP, listTenantsForMaster, SUBSCRIPTION_FILTERS, TENANT_STATUS_FILTERS, type SubscriptionFilter, type TenantStatusFilter } from "@/features/master/tenants-data";

export const metadata: Metadata = { title: "Lojas — Only Seller Master" };

const FILTER_LABELS: Record<"all" | TenantStatusFilter, string> = {
  all: "Todas",
  pending: "Pendentes",
  active: "Ativas",
  suspended: "Suspensas",
};

const SUBSCRIPTION_LABELS: Record<"all" | SubscriptionFilter, string> = {
  all: "Todas",
  active: "Ativa",
  past_due: "Em atraso",
  trialing: "Em trial",
  cancelled: "Cancelada",
};

interface PageProps {
  searchParams: Promise<{
    status?: string | string[];
    plano?: string | string[];
    assinatura?: string | string[];
    ordem?: string | string[];
    saude?: string | string[];
    q?: string | string[];
    page?: string | string[];
  }>;
}

/** Colapsa um parâmetro duplicado na URL (`?status=a&status=b`) no primeiro valor — mesma tolerância defensiva de entrada externa já aplicada a `status`/`q`/`page` abaixo (D11.4 §13). */
function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isValidFilter(value: string | undefined): value is TenantStatusFilter {
  return Boolean(value) && (TENANT_STATUS_FILTERS as readonly string[]).includes(value as string);
}

/**
 * Etapa 18 — substitui o `ComingSoon` de `/master/lojas` (Etapa 14) pela
 * gestão real de lojas. `canManage` (mudar status) é exclusivo de MASTER;
 * SUPPORT_AGENT enxerga a mesma listagem (mesmo nível de leitura que o
 * resto do `/master`, arquitetura §15), só sem os botões de ação —
 * `updateTenantStatusAction`/`update_tenant_status` também rejeitariam,
 * mas a UI já não oferece o botão para não sugerir uma ação que falharia.
 *
 * D11.4 — busca (nome/slug/e-mail do proprietário) e paginação real no
 * banco, ambas expressas na URL (`status`/`q`/`page`) junto do filtro de
 * status já existente. Trocar o status preserva `q` (e reseta `page`,
 * porque nenhum link de status carrega `page`); pesquisar preserva
 * `status` via campo oculto no formulário (e também reseta `page`, pelo
 * mesmo motivo: o formulário não tem campo `page`); paginar preserva os
 * dois. Nenhuma regra de negócio de lojas (ativar/suspender/trocar plano)
 * foi tocada.
 *
 * JON-197 — a listagem visual mora em `TenantListView` (compartilhada com
 * `/master/trials`): filtros sem voltar ao topo, transição curta nos
 * resultados e "voltar" do detalhe preservando filtros, rolagem e foco.
 */
export default async function MasterLojasPage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const statusParam = firstParam(raw.status);
  const q = firstParam(raw.q)?.slice(0, 100);
  const pageParam = firstParam(raw.page);

  const filter = isValidFilter(statusParam) ? statusParam : undefined;
  const pageNumber = pageParam ? Number(pageParam) : 1;
  const page = Number.isFinite(pageNumber) && pageNumber > 0 ? Math.floor(pageNumber) : 1;

  const [admin, plans] = await Promise.all([getCurrentPlatformAdmin(), listPlans()]);
  const isMaster = admin?.role === "MASTER";
  // Só aceita plano que existe e assinatura/ordem conhecidas: qualquer outro valor da URL é ignorado, nunca vai ao banco.
  const planParam = firstParam(raw.plano);
  const plan = plans.some((p) => p.id === planParam) ? planParam : undefined;
  const subParam = firstParam(raw.assinatura);
  const subscription = (SUBSCRIPTION_FILTERS as readonly string[]).includes(subParam ?? "") ? (subParam as SubscriptionFilter) : undefined;
  const sort = isMaster && firstParam(raw.ordem) === "mrr" ? "mrr" : undefined;
  const health = healthBandFromSlug(firstParam(raw.saude));

  const result = await listTenantsForMaster({ status: filter, plan, subscription, sort, health: health ?? undefined, withMoney: isMaster, q, page });
  const { total, pageCount } = result;
  // K0 — quem está bloqueado por senhas erradas aparece marcado na lista (o suporte vê, só o MASTER desbloqueia).
  const lockedUntil = await lockedUntilByEmail(result.tenants.map((tenant) => tenant.ownerEmail));
  const tenants = result.tenants.map((tenant) => ({ ...tenant, accessLockedUntil: lockedUntilFor(lockedUntil, tenant.ownerEmail) }));

  const filters: MasterListFilter[] = [
    {
      param: "status",
      label: "Situação",
      active: filter,
      options: (["all", ...TENANT_STATUS_FILTERS] as const).map((key) => ({ key: key === "all" ? undefined : key, label: FILTER_LABELS[key] })),
    },
    {
      param: "plano",
      label: "Plano",
      active: plan,
      options: [{ key: undefined, label: "Todos" }, ...plans.map((p) => ({ key: p.id, label: p.name }))],
    },
    {
      param: "assinatura",
      label: "Assinatura",
      active: subscription,
      options: (["all", ...SUBSCRIPTION_FILTERS] as const).map((key) => ({ key: key === "all" ? undefined : key, label: SUBSCRIPTION_LABELS[key] })),
    },
  ];
  filters.push({
    param: "saude",
    label: "Saúde",
    active: health ? HEALTH_BAND_SLUGS[health] : undefined,
    options: [{ key: undefined, label: "Todas" }, ...HEALTH_BANDS.map((band) => ({ key: HEALTH_BAND_SLUGS[band], label: HEALTH_BAND_LABELS[band] }))],
  });
  if (isMaster) {
    filters.push({
      param: "ordem",
      label: "Ordem",
      active: sort,
      options: [
        { key: undefined, label: "Mais recentes" },
        { key: "mrr", label: "Maior MRR" },
      ],
    });
  }

  return (
    <TenantListView
      base="/master/lojas"
      canManage={isMaster}
      emptyText="Nenhuma loja cadastrada."
      filters={filters}
      notice={
        result.truncated
          ? health
            ? `A nota foi calculada só para as ${HEALTH_LIST_CAP} lojas mais recentes do filtro (limite de leitura).`
            : "A ordenação por MRR considerou só as lojas mais recentes (limite de leitura)."
          : undefined
      }
      page={page}
      pageCount={pageCount}
      params={{ status: filter, plano: plan, assinatura: subscription, ordem: sort, saude: health ? HEALTH_BAND_SLUGS[health] : undefined, q }}
      showMrr={isMaster}
      summary={`${total} loja(s) ${filter ? FILTER_LABELS[filter].toLowerCase() : "no total"}${q ? ` correspondendo a "${q}"` : ""}.`}
      tenants={tenants}
      title="Lojas"
    />
  );
}
