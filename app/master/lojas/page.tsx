import type { Metadata } from "next";

import { TenantListView } from "@/components/master/tenant-list-view";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { listTenantsForMaster, TENANT_STATUS_FILTERS, type TenantStatusFilter } from "@/features/master/tenants-data";

export const metadata: Metadata = { title: "Lojas — Only Seller Master" };

const FILTER_LABELS: Record<"all" | TenantStatusFilter, string> = {
  all: "Todas",
  pending: "Pendentes",
  active: "Ativas",
  suspended: "Suspensas",
};

interface PageProps {
  searchParams: Promise<{ status?: string | string[]; q?: string | string[]; page?: string | string[] }>;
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

  const [admin, result] = await Promise.all([
    getCurrentPlatformAdmin(),
    listTenantsForMaster({ status: filter, q, page }),
  ]);
  const { tenants, total, pageCount } = result;

  return (
    <TenantListView
      base="/master/lojas"
      canManage={admin?.role === "MASTER"}
      emptyText="Nenhuma loja cadastrada."
      filter={{
        param: "status",
        active: filter,
        options: (["all", ...TENANT_STATUS_FILTERS] as const).map((key) => ({ key: key === "all" ? undefined : key, label: FILTER_LABELS[key] })),
      }}
      page={page}
      pageCount={pageCount}
      q={q}
      summary={`${total} loja(s) ${filter ? FILTER_LABELS[filter].toLowerCase() : "no total"}${q ? ` correspondendo a "${q}"` : ""}.`}
      tenants={tenants}
      title="Lojas"
    />
  );
}
