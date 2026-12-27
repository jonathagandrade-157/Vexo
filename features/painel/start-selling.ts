/**
 * Bloco "Comece a vender" do início do painel (JON-222 visual 5, parte D).
 * Só aparece para loja sem nenhum pedido (contagem conhecida) que pode
 * vender. Só produto ativo está na loja: rascunho e pausado contam no
 * checklist ("você já cadastrou"), não aqui.
 * - share: há produto ativo; o passo é divulgar o link da loja.
 * - publish: há produtos, nenhum ativo; o passo é publicar um.
 * - create: nenhum produto; o passo é cadastrar o primeiro.
 */
export type StartSellingStep = "share" | "publish" | "create";

export function startSellingStep(input: {
  hasOrders: boolean | null;
  tenantStatus: string;
  anyProduct: boolean;
  activeProducts: number | null;
}): StartSellingStep | null {
  if (input.hasOrders !== false || input.tenantStatus === "suspended") return null;
  if ((input.activeProducts ?? 0) > 0) return "share";
  // Contagem de ativos que falhou: não afirma que nada foi publicado.
  if (input.anyProduct && input.activeProducts === null) return null;
  return input.anyProduct ? "publish" : "create";
}
