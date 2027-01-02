/**
 * Bloco "Comece a vender" do início do painel (JON-222 visual 5, parte D).
 * Só aparece para loja sem nenhum pedido (contagem conhecida) cuja vitrine
 * abre de verdade: não suspensa, com a configuração concluída (senão a
 * vitrine diz "not_configured") e sem bloqueio de cobrança (senão
 * "billing_blocked"). Loja "pending" abre e recebe pedidos (a RLS de anon e
 * o checkout só barram suspensa e excluída), então pode divulgar. Só produto
 * ativo está na loja: rascunho e pausado contam no checklist, não aqui.
 * - share: há produto ativo; o passo é divulgar o link da loja.
 * - publish: há produtos, nenhum ativo; o passo é publicar um.
 * - create: nenhum produto; o passo é cadastrar o primeiro.
 */
export type StartSellingStep = "share" | "publish" | "create";

export function startSellingStep(input: {
  hasOrders: boolean | null;
  tenantStatus: string;
  /** onboarding concluído: sem isso a vitrine mostra "loja em configuração". */
  onboardingCompleted: boolean;
  /** is_storefront_blocked (cobrança); null = não deu para ler, então não convida a divulgar. */
  storefrontBlocked: boolean | null;
  anyProduct: boolean;
  activeProducts: number | null;
}): StartSellingStep | null {
  if (input.hasOrders !== false || input.tenantStatus === "suspended" || input.tenantStatus === "deleted") return null;
  if (!input.onboardingCompleted || input.storefrontBlocked !== false) return null;
  if ((input.activeProducts ?? 0) > 0) return "share";
  // Contagem de ativos que falhou: não afirma que nada foi publicado.
  if (input.anyProduct && input.activeProducts === null) return null;
  return input.anyProduct ? "publish" : "create";
}
