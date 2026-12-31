import type { Metadata } from "next";

import { TenantListView } from "@/components/master/tenant-list-view";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { listTenantsForMaster, TRIAL_STATUS_FILTERS, type TrialStatusFilter } from "@/features/master/tenants-data";

export const metadata: Metadata = { title: "Trials — Only Seller Master" };

const FILTER_LABELS: Record<"all" | TrialStatusFilter, string> = {
  all: "Todos",
  active: "Em andamento",
  ending: "Terminam em até 7 dias",
  expired: "Expirados",
  converted: "Convertidos",
};

interface PageProps {
  searchParams: Promise<{ trial?: string | string[]; q?: string | string[]; page?: string | string[] }>;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isTrialFilter(value: string | undefined): value is TrialStatusFilter {
  return Boolean(value) && (TRIAL_STATUS_FILTERS as readonly string[]).includes(value as string);
}

/**
 * JON-197 — substitui o `ComingSoon` de `/master/trials` pela lista real
 * das lojas com trial de cadastro (`trial_records`, leitura já liberada a
 * platform admins pela RLS). Mesma listagem, busca, paginação e ações de
 * `/master/lojas`; o filtro aqui é a situação do trial.
 */
export default async function MasterTrialsPage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const trialParam = firstParam(raw.trial);
  const q = firstParam(raw.q)?.slice(0, 100);
  const pageParam = firstParam(raw.page);

  const trial = isTrialFilter(trialParam) ? trialParam : undefined;
  const pageNumber = pageParam ? Number(pageParam) : 1;
  const page = Number.isFinite(pageNumber) && pageNumber > 0 ? Math.floor(pageNumber) : 1;

  const [admin, result] = await Promise.all([getCurrentPlatformAdmin(), listTenantsForMaster({ trial: trial ?? true, q, page })]);
  const { tenants, total, pageCount } = result;

  return (
    <TenantListView
      base="/master/trials"
      canManage={admin?.role === "MASTER"}
      emptyText="Nenhuma loja com trial de cadastro."
      filters={[
        {
          param: "trial",
          label: "Trial",
          active: trial,
          options: (["all", ...TRIAL_STATUS_FILTERS] as const).map((key) => ({ key: key === "all" ? undefined : key, label: FILTER_LABELS[key] })),
        },
      ]}
      page={page}
      pageCount={pageCount}
      params={{ trial, q }}
      showMrr={false}
      summary={`${total} loja(s) com trial ${trial ? FILTER_LABELS[trial].toLowerCase() : "no total"}${q ? ` correspondendo a "${q}"` : ""}.`}
      tenants={tenants}
      title="Trials"
    />
  );
}
