/**
 * JON-197 — URLs das listas do MASTER (Lojas e Trials) e o "voltar" do
 * detalhe da loja. Puro (sem servidor) para ser testado e usado tanto em
 * Server quanto em Client Components.
 */

export const MASTER_LIST_PATHS = ["/master/lojas", "/master/trials"] as const;
export type MasterListPath = (typeof MASTER_LIST_PATHS)[number];

export interface MasterListParams {
  status?: string;
  trial?: string;
  /** JON-266 D — plano (id), situação da assinatura e ordenação. */
  plano?: string;
  assinatura?: string;
  ordem?: string;
  /** JON-266 K4 — faixa de saúde (`saudavel`, `atencao`, `risco`). */
  saude?: string;
  q?: string;
  page?: number;
}

export function buildMasterListHref(base: MasterListPath, params: MasterListParams): string {
  const search = new URLSearchParams();
  if (params.status) search.set("status", params.status);
  if (params.trial) search.set("trial", params.trial);
  if (params.plano) search.set("plano", params.plano);
  if (params.assinatura) search.set("assinatura", params.assinatura);
  if (params.ordem) search.set("ordem", params.ordem);
  if (params.saude) search.set("saude", params.saude);
  if (params.q) search.set("q", params.q);
  if (params.page && params.page > 1) search.set("page", String(params.page));
  const qs = search.toString();
  return qs ? `${base}?${qs}` : base;
}

/**
 * Caminho de volta vindo da URL (`?voltar=`). Só aceita as listas do MASTER
 * (Lojas e Trials), o painel de métricas e a visão geral, com query, sem host, protocolo ou hash — qualquer outra coisa
 * volta para a lista de lojas (evita redirecionamento aberto).
 */
export function safeMasterReturnPath(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || raw.length > 300) return "/master/lojas";
  if (!/^\/master(\/(lojas|trials|metricas))?(\?[A-Za-z0-9%=&._~+-]*)?$/.test(raw)) return "/master/lojas";
  return raw;
}

/** Âncora da linha da loja na lista: o "voltar" rola até ela e devolve o foco. */
export function tenantRowAnchor(tenantId: string): string {
  return `loja-${tenantId}`;
}

export function tenantDetailHref(tenantId: string, returnPath: string): string {
  return `/master/lojas/${tenantId}?voltar=${encodeURIComponent(returnPath)}`;
}

export function returnHref(returnPath: string, tenantId: string): string {
  return `${returnPath}#${tenantRowAnchor(tenantId)}`;
}
