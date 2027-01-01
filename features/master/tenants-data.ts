import "server-only";

import { loadTenantHealth, type TenantHealthView } from "@/features/master/health-data";
import type { HealthBand } from "@/features/master/health";
import { subscriptionMrrCents, TRIALS_ENDING_WINDOW_DAYS, type BillingCycle } from "@/features/master/attention";
import { effectiveTrialStatus, PAYING_SUBSCRIPTION_EMBED, withEndingTrialFilter, withExpiredTrialFilter } from "@/features/master/trial-status";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const TENANT_STATUS_FILTERS = ["pending", "active", "suspended"] as const;
export type TenantStatusFilter = (typeof TENANT_STATUS_FILTERS)[number];

/** JON-197 — situação do trial de cadastro (`trial_records.status`) usada pela tela /master/trials. */
export const TRIAL_STATUS_FILTERS = ["active", "ending", "expired", "converted"] as const;
export type TrialStatusFilter = (typeof TRIAL_STATUS_FILTERS)[number];

/** JON-266 D — situação da assinatura usada como filtro da lista de lojas. */
export const SUBSCRIPTION_FILTERS = ["active", "past_due", "trialing", "cancelled"] as const;
export type SubscriptionFilter = (typeof SUBSCRIPTION_FILTERS)[number];

export const TENANT_SORTS = ["recent", "mrr"] as const;
export type TenantSort = (typeof TENANT_SORTS)[number];

/** Ordenar por MRR exige ler todas as lojas do filtro (o PostgREST não ordena a loja pelo preço do plano); acima disto a lista avisa. */
const MRR_SORT_CAP = 5000;

/** D11.4 — mesmo tamanho de página já usado em `features/orders/data.ts`/`features/master/audit-data.ts`. */
export const TENANT_PAGE_SIZE = 20;

export interface MasterTenantRow {
  id: string;
  name: string;
  slug: string;
  segment: string | null;
  status: string;
  createdAt: string;
  ownerName: string | null;
  ownerEmail: string | null;
  planName: string | null;
  trialStatus: string | null;
  trialEndsAt: string | null;
  /** Situação da assinatura (`subscriptions.status`), ou `null` sem assinatura. */
  subscriptionStatus: string | null;
  /** MRR da loja em centavos; `null` sem assinatura ativa com preço — e sempre `null` para quem não é MASTER. */
  mrrCents: number | null;
  /** K0 — até quando o proprietário está bloqueado por senhas erradas (ISO), preenchido pela página da lista; `null` = livre. */
  accessLockedUntil?: string | null;
  /** JON-266 K4 — nota de saúde (0 a 100), faixa e motivo principal; só números, nenhum valor em dinheiro (o suporte também vê). */
  health?: { score: number; band: HealthBand; mainReason: string | null } | null;
}

function first<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function rowMrrCents(row: { subscriptions: unknown }): number | null {
  const sub = first(row.subscriptions as TenantListSubscription | TenantListSubscription[] | null);
  if (!sub?.status) return null;
  const plan = first(sub.plans);
  if (!plan) return null;
  return subscriptionMrrCents(sub.status, sub.billing_cycle ?? null, {
    monthlyPrice: plan.monthly_price == null ? null : Number(plan.monthly_price),
    yearlyPrice: plan.yearly_price == null ? null : Number(plan.yearly_price),
  });
}

interface TenantJoinRow {
  id: string;
  name: string;
  slug: string;
  segment: string | null;
  status: string;
  created_at: string;
  onboarding_completed_at: string | null;
  trial_records: { status: string; ends_at: string }[] | { status: string; ends_at: string } | null;
  subscriptions: TenantListSubscription | TenantListSubscription[] | null;
}

interface TenantListSubscription {
  status?: string;
  billing_cycle?: BillingCycle | null;
  plans: ListPlan | ListPlan[] | null;
}
interface ListPlan {
  name: string;
  monthly_price?: number | string | null;
  yearly_price?: number | string | null;
}

export interface ListTenantsForMasterOptions {
  status?: TenantStatusFilter;
  /**
   * JON-197 — só lojas com trial de cadastro: `true` traz todas as que têm
   * registro de trial; um status filtra por ele (inner join em trial_records).
   */
  trial?: true | TrialStatusFilter;
  /** JON-266 D — plano atual (id) e situação da assinatura; ambos usam `subscriptions!inner`. */
  plan?: string;
  subscription?: SubscriptionFilter;
  /** `mrr` só vale com `withMoney` (receita é restrita a MASTER). */
  sort?: TenantSort;
  withMoney?: boolean;
  /** K4 — só lojas de uma faixa de saúde; lê as lojas do filtro (até `HEALTH_LIST_CAP`, das mais novas) e ordena pela menor nota. */
  health?: HealthBand;
  /** Busca livre — combinada com OR entre nome, slug e e-mail do proprietário (D11.4 §8). */
  q?: string;
  /** 1-based, mesma convenção de `features/orders/data.ts`/`features/master/audit-data.ts`. */
  page?: number;
}

export interface TenantListResult {
  tenants: MasterTenantRow[];
  total: number;
  page: number;
  pageCount: number;
  /** `true` quando a ordenação por MRR olhou só as lojas mais recentes (passou do limite de leitura). */
  truncated?: boolean;
}

/** Ao filtrar por faixa de saúde a nota é calculada para as lojas mais novas do filtro, até este limite (cada loja lê vários dados). */
export const HEALTH_LIST_CAP = 500;

/**
 * Mesmo raciocínio de sanitização já duplicado localmente em
 * `features/orders/data.ts`/`features/master/audit-data.ts` (nunca
 * compartilhado entre features de propósito) — escapa `,`/`(`/`)`
 * (sintaxe de filtro do `.or()` do PostgREST) e os curingas de `LIKE`
 * (`%`/`_`), nunca interpretados como sintaxe.
 */
function sanitizeSearchTerm(raw: string): string {
  return raw
    .replace(/[,()]/g, " ")
    .replace(/[%_\\]/g, (c) => `\\${c}`)
    .trim()
    .slice(0, 100);
}

/**
 * D11.4 §7 — resolve quais `tenant_id` têm um OWNER cujo e-mail combina com
 * o termo buscado, para poder incluí-los no `.or()` da query principal de
 * `tenants`. Duas consultas reais no banco (nunca "trazer tudo para
 * memória"): `profiles` por e-mail (RLS já libera para platform admin,
 * migration 0009: "platform admins can select all profiles") → `tenant_members`
 * pelos `user_id` encontrados, filtrando OWNER em memória sobre esse
 * conjunto já pequeno — mesmo padrão já usado logo abaixo para resolver o
 * proprietário de exibição de cada linha (nunca um embed novo via `!inner`:
 * este projeto já decidiu explicitamente não depender desse recurso do
 * PostgREST — ver comentário em `features/storefront/catalog.ts`).
 */
async function resolveOwnerMatchTenantIds(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  term: string,
): Promise<string[]> {
  const { data: profileMatches } = await supabase.from("profiles").select("id").ilike("email", `%${term}%`);
  const profileIds = ((profileMatches ?? []) as { id: string }[]).map((p) => p.id);
  if (profileIds.length === 0) return [];

  const { data: memberRows } = await supabase
    .from("tenant_members")
    .select("tenant_id, role:roles(key)")
    .in("user_id", profileIds);

  return [
    ...new Set(
      ((memberRows ?? []) as unknown as { tenant_id: string; role: { key: string } | { key: string }[] | null }[])
        .filter((m) => first(m.role)?.key === "OWNER")
        .map((m) => m.tenant_id),
    ),
  ];
}

/**
 * Listagem de lojas para o painel MASTER (Etapa 18; busca e paginação real
 * no banco desde D11.4). RLS de `tenants` (migration 20260817220012) já
 * deixa `is_platform_admin()` (MASTER ou SUPPORT_AGENT) ver TODOS os
 * tenants — não é uma consulta nova de autorização, só um novo consumidor
 * do que já existe.
 *
 * `profiles` não tem FK direta com `tenant_members` (ambos referenciam
 * `auth.users` separadamente) — por isso o proprietário é resolvido em
 * duas consultas extras, nunca um embed do PostgREST através de uma
 * relação que não existe de verdade.
 *
 * D3.2-B Ponto 2F.4 (correção, preservada intocada) — `subscriptions` tem
 * DUAS FKs para `plans` (`plan_id` e `pending_plan_id`, esta desde a
 * migration 20260817220070), então o embed `subscriptions(plans(...))`
 * sem desambiguação é rejeitado pelo PostgREST (PGRST201, "more than one
 * relationship was found") — a query inteira falhava, e como o `error`
 * era descartado, virava silenciosamente `[]`. `plans!subscriptions_plan_id_fkey`
 * fixa explicitamente a relação pelo plano ATUAL (nunca `pending_plan_id`,
 * que não existe para exibição aqui). Uma falha real do Supabase agora
 * propaga como exceção (nunca vira `[]`) — mesma lógica de "log técnico
 * sem PII + lançar", só que aqui lançar é o comportamento certo (painel
 * interno da equipe VEXO, não uma tela de cliente): cai no error.tsx de
 * `/master/lojas`, nunca fica indistinguível de "nenhuma loja".
 *
 * D11.4 — paginação real via `range()` + `count: "exact"` (mesmo padrão de
 * `listOrders`/`listAuditLogsForMaster`), busca por nome/slug via `.or()`
 * ilike direto na query principal, e por e-mail do proprietário via os
 * `tenant_id` resolvidos acima, incluídos no MESMO `.or()` (nunca uma
 * segunda query paginada nem filtro em memória) — as três dimensões
 * combinam como OR entre si e como AND com o filtro de `status`.
 */
export async function listTenantsForMaster(opts: ListTenantsForMasterOptions = {}): Promise<TenantListResult> {
  const supabase = await createSupabaseServerClient();
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const from = (page - 1) * TENANT_PAGE_SIZE;
  const to = from + TENANT_PAGE_SIZE - 1;
  const withMoney = Boolean(opts.withMoney);
  const byHealth = Boolean(opts.health);
  const sortByMrr = opts.sort === "mrr" && withMoney && !byHealth;
  const subscriptionInner = Boolean(opts.plan || opts.subscription);
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();

  // Receita (preços do plano) só entra para MASTER: para os demais a coluna nem é pedida ao banco.
  const planColumns = withMoney ? "name, monthly_price, yearly_price" : "name";
  const subscriptionColumns = `status${withMoney ? ", billing_cycle" : ""}, plans!subscriptions_plan_id_fkey(${planColumns})`;
  const needsPaying = opts.trial === "expired" || opts.trial === "ending";
  const select = `id, name, slug, segment, status, created_at, onboarding_completed_at, trial_records${opts.trial ? "!inner" : ""}(status, ends_at), subscriptions${subscriptionInner ? "!inner" : ""}(${subscriptionColumns})${needsPaying ? `, ${PAYING_SUBSCRIPTION_EMBED}` : ""}`;

  let search: string[] | null = null;
  const searchTerm = opts.q?.trim();
  if (searchTerm) {
    const term = sanitizeSearchTerm(searchTerm);
    if (term.length > 0) {
      const ownerTenantIds = await resolveOwnerMatchTenantIds(supabase, term);
      search = [`name.ilike.%${term}%`, `slug.ilike.%${term}%`];
      if (ownerTenantIds.length > 0) search.push(`id.in.(${ownerTenantIds.join(",")})`);
    }
  }

  // Mesmos filtros nos dois caminhos (página direta e ordenação por MRR), para a contagem nunca divergir.
  // Tipagem mínima: o tipo gerado do supabase-js estoura a inferência com embeds por alias.
  const build = () => {
    let query = supabase.from("tenants").select(select, { count: "exact" }).order("created_at", { ascending: false });
    if (opts.status) query = query.eq("status", opts.status);
    if (opts.plan) query = query.eq("subscriptions.plan_id", opts.plan);
    if (opts.subscription) query = query.eq("subscriptions.status", opts.subscription);
    if (opts.trial && opts.trial !== true) {
      // Situação efetiva (features/master/trial-status.ts): trial vencido segue 'active' no banco.
      if (opts.trial === "expired") query = withExpiredTrialFilter(query, nowIso);
      else if (opts.trial === "ending") {
        const endIso = new Date(nowDate.getTime() + TRIALS_ENDING_WINDOW_DAYS * 86_400_000).toISOString();
        query = withEndingTrialFilter(query, nowIso, endIso);
      } else if (opts.trial === "active") query = query.eq("trial_records.status", "active").gt("trial_records.ends_at", nowIso);
      else query = query.eq("trial_records.status", opts.trial);
    }
    if (search) query = query.or(search.join(","));
    return query;
  };

  let tenants: TenantJoinRow[];
  let total: number;
  let truncated = false;

  let healthMap: Map<string, TenantHealthView> | null = null;

  if (sortByMrr || byHealth) {
    // O PostgREST não ordena a loja pelo preço do plano da assinatura: lê as lojas do filtro (até MRR_SORT_CAP, das mais
    // novas), ordena aqui por MRR (maior primeiro; sem MRR por último; empate pela criação) e fatia a página.
    const rows: TenantJoinRow[] = [];
    let count = 0;
    for (let start = 0; start < MRR_SORT_CAP; start += 1000) {
      const { data, error, count: exact } = await build().range(start, start + 999);
      if (error) {
        console.error("[listTenantsForMaster] failed to load tenants for MRR sort", { error: error.message });
        throw new Error("Não foi possível carregar as lojas.");
      }
      count = exact ?? count;
      const chunk = (data ?? []) as unknown as TenantJoinRow[];
      rows.push(...chunk);
      if (chunk.length < 1000) break;
    }
    truncated = count > rows.length;
    if (byHealth) {
      const scored = rows.slice(0, HEALTH_LIST_CAP);
      truncated = truncated || rows.length > HEALTH_LIST_CAP;
      healthMap = await loadTenantHealth(
        scored.map((t) => ({ id: t.id, createdAt: t.created_at, onboardingCompletedAt: t.onboarding_completed_at, subscriptionStatus: first(t.subscriptions)?.status ?? null })),
        nowDate,
      );
      const inBand = scored.filter((t) => healthMap!.get(t.id)?.band === opts.health);
      inBand.sort((x, y) => healthMap!.get(x.id)!.score - healthMap!.get(y.id)!.score || x.name.localeCompare(y.name, "pt-BR"));
      total = inBand.length;
      tenants = inBand.slice(from, to + 1);
    } else {
      const mrrOf = (row: TenantJoinRow) => rowMrrCents(row);
      rows.sort((x, y) => (mrrOf(y) ?? -1) - (mrrOf(x) ?? -1) || y.created_at.localeCompare(x.created_at));
      total = count || rows.length;
      tenants = rows.slice(from, to + 1);
    }
  } else {
    const { data, error, count } = await build().range(from, to);
    if (error) {
      console.error("[listTenantsForMaster] failed to load tenants", { status: opts.status, error: error.message });
      throw new Error("Não foi possível carregar as lojas.");
    }
    tenants = (data ?? []) as unknown as TenantJoinRow[];
    total = count ?? 0;
  }
  const pageCount = Math.max(1, Math.ceil(total / TENANT_PAGE_SIZE));

  if (tenants.length === 0) return { tenants: [], total, page, pageCount, truncated };

  const tenantIds = tenants.map((t) => t.id);
  healthMap ??= await loadTenantHealth(
    tenants.map((t) => ({ id: t.id, createdAt: t.created_at, onboardingCompletedAt: t.onboarding_completed_at, subscriptionStatus: first(t.subscriptions)?.status ?? null })),
    nowDate,
  );

  const { data: memberRows } = await supabase
    .from("tenant_members")
    .select("tenant_id, user_id, role:roles(key)")
    .in("tenant_id", tenantIds);

  const ownerUserIdByTenant = new Map<string, string>();
  for (const row of (memberRows ?? []) as unknown as {
    tenant_id: string;
    user_id: string;
    role: { key: string } | { key: string }[] | null;
  }[]) {
    if (first(row.role)?.key === "OWNER") {
      ownerUserIdByTenant.set(row.tenant_id, row.user_id);
    }
  }

  const ownerUserIds = [...new Set(ownerUserIdByTenant.values())];
  const { data: profileRows } = ownerUserIds.length
    ? await supabase.from("profiles").select("id, full_name, email").in("id", ownerUserIds)
    : { data: [] as { id: string; full_name: string | null; email: string | null }[] };

  const profileById = new Map((profileRows ?? []).map((p) => [p.id, p]));

  const rows = tenants.map((t) => {
    const ownerUserId = ownerUserIdByTenant.get(t.id);
    const owner = ownerUserId ? profileById.get(ownerUserId) : undefined;
    const trial = first(t.trial_records);
    const subscription = first(t.subscriptions);
    const plan = subscription ? first(subscription.plans) : null;

    return {
      id: t.id,
      name: t.name,
      slug: t.slug,
      segment: t.segment,
      status: t.status,
      createdAt: t.created_at,
      ownerName: owner?.full_name ?? null,
      ownerEmail: owner?.email ?? null,
      planName: plan?.name ?? null,
      trialStatus: trial ? effectiveTrialStatus(trial.status, trial.ends_at, new Date(), subscription?.status ?? null) : null,
      trialEndsAt: trial?.ends_at ?? null,
      subscriptionStatus: subscription?.status ?? null,
      mrrCents: withMoney ? rowMrrCents(t) : null,
      health: (() => {
        const view = healthMap?.get(t.id);
        return view ? { score: view.score, band: view.band, mainReason: view.mainReason } : null;
      })(),
    };
  });

  return { tenants: rows, total, page, pageCount, truncated };
}

export interface MasterTenantMember {
  userId: string;
  fullName: string | null;
  email: string | null;
  roleKey: string;
}

/** Assinatura da loja para a seção "Plano da loja" (Etapa 20.1) — inclui `id`/`planId` porque `updateTenantPlanAction` precisa deles, além dos dados só de exibição (preço, status, datas). */
export interface TenantSubscriptionForMaster {
  id: string;
  planId: string;
  planSlug: string;
  planName: string;
  monthlyPrice: number | null;
  yearlyPrice: number | null;
  status: string;
  billingCycle: BillingCycle | null;
  trialEnd: string | null;
  currentPeriodEnd: string | null;
}

export interface MasterTenantDetail extends MasterTenantRow {
  onboardingCompletedAt: string | null;
  members: MasterTenantMember[];
  /** `null` quando a loja não tem nenhuma assinatura ainda — a Etapa 20.1 nunca cria uma automaticamente (só troca `plan_id` de uma já existente). */
  subscription: TenantSubscriptionForMaster | null;
}

interface TenantDetailSubscriptionRow {
  id: string;
  plan_id: string;
  status: string;
  billing_cycle: BillingCycle | null;
  trial_end: string | null;
  current_period_end: string | null;
  plans: { name: string; slug: string; monthly_price: number | null; yearly_price: number | null } | { name: string; slug: string; monthly_price: number | null; yearly_price: number | null }[] | null;
}

/**
 * Detalhe de uma loja para `/master/lojas/[id]` — mesma fonte de dados da
 * listagem, só escopada a um tenant e com todos os membros (não só o
 * OWNER). Select próprio (não reaproveita `TenantJoinRow`) porque só aqui
 * precisamos dos campos de `subscriptions` usados pela troca de plano
 * (Etapa 20.1) — a listagem continua enxuta.
 *
 * D3.2-B Ponto 2F.4 (correção) — mesma desambiguação de
 * `listTenantsForMaster` (`plans!subscriptions_plan_id_fkey`, nunca
 * `pending_plan_id`) e mesma regra: um `error` real do Supabase lança,
 * nunca vira `null` — `null` continua reservado exclusivamente para "esse
 * tenant_id não existe" (nenhuma linha, sem erro), que é o que
 * `app/master/lojas/[id]/page.tsx` usa para decidir `notFound()`.
 */
export async function getTenantDetailForMaster(tenantId: string): Promise<MasterTenantDetail | null> {
  const supabase = await createSupabaseServerClient();

  const { data: tenant, error } = await supabase
    .from("tenants")
    .select(
      "id, name, slug, segment, status, onboarding_completed_at, created_at, trial_records(status, ends_at), subscriptions(id, plan_id, status, billing_cycle, trial_end, current_period_end, plans!subscriptions_plan_id_fkey(name, slug, monthly_price, yearly_price))",
    )
    .eq("id", tenantId)
    .maybeSingle();

  if (error) {
    console.error("[getTenantDetailForMaster] failed to load tenant", { tenantId, error: error.message });
    throw new Error("Não foi possível carregar os dados da loja.");
  }
  if (!tenant) return null;
  const t = tenant as unknown as Omit<TenantJoinRow, "subscriptions"> & {
    onboarding_completed_at: string | null;
    subscriptions: TenantDetailSubscriptionRow | TenantDetailSubscriptionRow[] | null;
  };

  const { data: memberRows } = await supabase
    .from("tenant_members")
    .select("user_id, role:roles(key)")
    .eq("tenant_id", tenantId)
    .eq("status", "active");

  const members = (memberRows ?? []) as unknown as { user_id: string; role: { key: string } | { key: string }[] | null }[];
  const userIds = members.map((m) => m.user_id);

  const { data: profileRows } = userIds.length
    ? await supabase.from("profiles").select("id, full_name, email").in("id", userIds)
    : { data: [] as { id: string; full_name: string | null; email: string | null }[] };
  const profileById = new Map((profileRows ?? []).map((p) => [p.id, p]));

  const ownerUserId = members.find((m) => first(m.role)?.key === "OWNER")?.user_id;
  const owner = ownerUserId ? profileById.get(ownerUserId) : undefined;
  const trial = first(t.trial_records);
  const subscription = first(t.subscriptions);
  const plan = subscription ? first(subscription.plans) : null;

  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    segment: t.segment,
    status: t.status,
    createdAt: t.created_at,
    onboardingCompletedAt: t.onboarding_completed_at,
    ownerName: owner?.full_name ?? null,
    ownerEmail: owner?.email ?? null,
    planName: plan?.name ?? null,
    trialStatus: trial ? effectiveTrialStatus(trial.status, trial.ends_at, new Date(), subscription?.status ?? null) : null,
    trialEndsAt: trial?.ends_at ?? null,
    subscriptionStatus: subscription?.status ?? null,
    mrrCents: null,
    members: members.map((m) => ({
      userId: m.user_id,
      fullName: profileById.get(m.user_id)?.full_name ?? null,
      email: profileById.get(m.user_id)?.email ?? null,
      roleKey: first(m.role)?.key ?? "—",
    })),
    subscription:
      subscription && plan
        ? {
            id: subscription.id,
            planId: subscription.plan_id,
            planSlug: plan.slug,
            planName: plan.name,
            monthlyPrice: plan.monthly_price,
            yearlyPrice: plan.yearly_price,
            status: subscription.status,
            billingCycle: subscription.billing_cycle,
            trialEnd: subscription.trial_end,
            currentPeriodEnd: subscription.current_period_end,
          }
        : null,
  };
}

export interface TenantInvoiceForMaster {
  id: string;
  status: "PENDING" | "PAID" | "FAILED" | "CANCELLED" | "REFUNDED";
  amountCents: number;
  dueAt: string;
  paidAt: string | null;
  failedAt: string | null;
}

/**
 * JON-266 D — últimas cobranças de assinatura da loja (só MASTER chama: valores são financeiros). RLS de `billing_invoices`
 * já libera platform admin; o motivo bruto da falha do gateway (`failure_reason`) não é lido aqui.
 */
export async function listTenantInvoicesForMaster(tenantId: string, limit = 5): Promise<TenantInvoiceForMaster[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("billing_invoices")
    .select("id, status, amount, due_at, paid_at, failed_at")
    .eq("tenant_id", tenantId)
    .order("due_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("[listTenantInvoicesForMaster] failed", { tenantId, error: error.message });
    throw new Error("Não foi possível carregar as cobranças da loja.");
  }
  return ((data ?? []) as unknown as { id: string; status: TenantInvoiceForMaster["status"]; amount: number | string; due_at: string; paid_at: string | null; failed_at: string | null }[]).map((row) => ({
    id: row.id,
    status: row.status,
    amountCents: Math.round(Number(row.amount) * 100),
    dueAt: row.due_at,
    paidAt: row.paid_at,
    failedAt: row.failed_at,
  }));
}

export interface TenantChannelForMaster {
  channel: string;
  status: string;
  syncStatus: string;
  lastSuccessfulSyncAt: string | null;
}

/** JON-266 D — canais de venda conectados da loja e a saúde da última sincronização (sem credenciais: a tabela de credenciais nem tem policy). */
export async function listTenantChannelsForMaster(tenantId: string): Promise<TenantChannelForMaster[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("sales_channel_connections")
    .select("channel, status, sync_status, last_successful_sync_at")
    .eq("tenant_id", tenantId)
    .neq("status", "disconnected")
    .order("channel", { ascending: true });
  if (error) {
    console.error("[listTenantChannelsForMaster] failed", { tenantId, error: error.message });
    throw new Error("Não foi possível carregar os canais da loja.");
  }
  return ((data ?? []) as unknown as { channel: string; status: string; sync_status: string; last_successful_sync_at: string | null }[]).map((row) => ({
    channel: row.channel,
    status: row.status,
    syncStatus: row.sync_status,
    lastSuccessfulSyncAt: row.last_successful_sync_at,
  }));
}
