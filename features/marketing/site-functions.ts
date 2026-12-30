/**
 * O que a página inicial promete (JON-274). Cada função tem:
 * - `route`: a tela do painel (ou área) onde ela vive, conferida por teste contra `app/`;
 * - `proof`: arquivos de teste que a exercitam, conferidos por teste (existem e não estão vazios);
 * - `state`: "available" só com prova; "homologation" para o que foi construído mas ainda não
 *   foi provado com conta real (marketplaces, envio de saldo, pagamento online).
 *
 * Regra do site: nenhuma frase promete mais do que o estado permite. Função que não existe ou
 * não está pronta (emissão de nota fiscal, ERP) fica fora daqui.
 */
export type FunctionState = "available" | "homologation";

export type SiteFunction = {
  id: string;
  name: string;
  /** Uma frase curta, do ponto de vista de quem vende. */
  sentence: string;
  state: FunctionState;
  route: string;
  proof: string[];
};

export type FunctionGroup = {
  id: "vender" | "controlar" | "saber" | "equipe";
  title: string;
  lead: string;
  items: SiteFunction[];
};

export const FUNCTION_GROUPS: FunctionGroup[] = [
  {
    id: "vender",
    title: "Vender",
    lead: "Site e balcão vendem do mesmo estoque. Os marketplaces entram em seguida.",
    items: [
      {
        id: "loja",
        name: "Loja online",
        sentence: "Vitrine com a sua marca, carrinho e pedido pelo site ou pelo WhatsApp.",
        state: "available",
        route: "/painel/aparencia",
        proof: ["tests/e2e/isolated-commerce.spec.ts", "tests/e2e/storefront-smoke.spec.ts", "tests/e2e/checkout-summary.spec.ts"],
      },
      {
        id: "pdv",
        name: "Balcão (PDV)",
        sentence: "Abra o caixa, venda em dinheiro e Pix e feche o dia sabendo quanto deve ter na gaveta.",
        state: "available",
        route: "/painel/pdv",
        proof: ["tests/e2e/merchant-pdv.spec.ts", "tests/integration/pdv-balcao.test.ts"],
      },
      {
        id: "cupons",
        name: "Cupons",
        sentence: "Desconto em valor ou frete grátis, com mínimo de compra e aviso claro ao cliente.",
        state: "available",
        route: "/painel/cupons",
        proof: ["tests/e2e/coupons.spec.ts", "tests/integration/coupons.test.ts"],
      },
      {
        id: "marketplaces",
        name: "Marketplaces",
        sentence: "Mercado Livre, Shopee e TikTok Shop ligados ao seu estoque. Em homologação: ainda não provado com conta real.",
        state: "homologation",
        route: "/painel/canais",
        proof: ["tests/e2e/merchant-channel-stock.spec.ts", "tests/e2e/merchant-channel-shopee.spec.ts", "tests/e2e/merchant-channel-listing-import.spec.ts"],
      },
      {
        id: "pagamento-online",
        name: "Pagamento online",
        sentence: "Pix e cartão pelo Mercado Pago no checkout. Em homologação: falta a prova com conta real.",
        state: "homologation",
        route: "/painel/configuracoes/pagamentos",
        proof: ["tests/integration/payments.test.ts", "tests/integration/reconcile-stale-payments.test.ts"],
      },
    ],
  },
  {
    id: "controlar",
    title: "Controlar",
    lead: "Um estoque só, do pedido de compra à entrega.",
    items: [
      {
        id: "estoque",
        name: "Estoque único",
        sentence: "Saldo físico e reservado em um lugar, com contagem, avaria e transferência entre filiais.",
        state: "available",
        route: "/painel/estoque",
        proof: ["tests/e2e/merchant-inventory.spec.ts", "tests/integration/inventory-control.test.ts"],
      },
      {
        id: "series",
        name: "Números de série e garantia",
        sentence: "Registre o número de série na compra, na venda e na troca por garantia.",
        state: "available",
        route: "/painel/estoque/series",
        proof: ["tests/e2e/merchant-serials.spec.ts", "tests/integration/serials-warranty.test.ts"],
      },
      {
        id: "compras",
        name: "Compras e recebimento",
        sentence: "Pedido ao fornecedor com recebimento parcial: o estoque sobe só com o que chegou.",
        state: "available",
        route: "/painel/compras",
        proof: ["tests/e2e/merchant-purchases.spec.ts", "tests/integration/purchases.test.ts"],
      },
      {
        id: "expedicao",
        name: "Expedição",
        sentence: "Separe por volume, registre a etiqueta e despache sem duplicar a baixa.",
        state: "available",
        route: "/painel/expedicao",
        proof: ["tests/e2e/merchant-fulfillment.spec.ts", "tests/integration/fulfillment.test.ts"],
      },
      {
        id: "pos-venda",
        name: "Trocas e devoluções",
        sentence: "Troca com diferença de valor, inspeção do produto e histórico do atendimento.",
        state: "available",
        route: "/painel/pdv/atendimento",
        proof: ["tests/e2e/merchant-after-sales.spec.ts", "tests/integration/after-sales.test.ts"],
      },
      {
        id: "envio-saldo",
        name: "Envio de saldo aos marketplaces",
        sentence: "O Only Seller atualiza a quantidade dos anúncios. Em homologação e desligado até a prova com conta real.",
        state: "homologation",
        route: "/painel/canais",
        proof: ["tests/e2e/merchant-channels-copy.spec.ts", "tests/e2e/merchant-channel-stock.spec.ts"],
      },
    ],
  },
  {
    id: "saber",
    title: "Saber quanto sobrou",
    lead: "O lucro aparece na venda, não só no fim do mês.",
    items: [
      {
        id: "lucro",
        name: "Lucro por venda",
        sentence: "Cada pedido mostra quanto sobrou depois do custo, das taxas e do frete.",
        state: "available",
        route: "/painel/pedidos",
        proof: ["tests/e2e/sale-profit.spec.ts", "tests/unit/sale-profit-logic.test.ts"],
      },
      {
        id: "margem",
        name: "Margem por canal",
        sentence: "Regra de taxa por canal, previsto contra recebido e aviso quando falta o custo.",
        state: "available",
        route: "/painel/financeiro/margem",
        proof: ["tests/e2e/merchant-margin.spec.ts"],
      },
      {
        id: "financeiro",
        name: "Financeiro e conciliação",
        sentence: "Recebimento parcial, estorno e repasse conferidos contra o extrato.",
        state: "available",
        route: "/painel/financeiro/conciliacao",
        proof: ["tests/e2e/merchant-finance.spec.ts"],
      },
      {
        id: "contador",
        name: "Acesso do contador",
        sentence: "Seu contador entra só na área dele e baixa a exportação por competência.",
        state: "available",
        route: "/contador",
        proof: ["tests/e2e/merchant-fiscal.spec.ts", "tests/integration/fiscal.test.ts"],
      },
    ],
  },
  {
    id: "equipe",
    title: "Organizar a equipe",
    lead: "Cada pessoa vê e faz só o que é dela.",
    items: [
      {
        id: "permissoes",
        name: "Permissões",
        sentence: "Convide a equipe com função definida; o servidor recusa o que a função não permite.",
        state: "available",
        route: "/painel/equipe",
        proof: ["tests/e2e/merchant-permissions.spec.ts"],
      },
      {
        id: "filiais",
        name: "Filiais e caixas",
        sentence: "Venda em uma filial e retire em outra, com caixa próprio e comissão por vendedor.",
        state: "available",
        route: "/painel/configuracoes/filiais",
        proof: ["tests/e2e/merchant-sales-team.spec.ts", "tests/integration/branches-sales-team.test.ts"],
      },
      {
        id: "clientes",
        name: "Clientes e orçamentos",
        sentence: "Cadastro de clientes e orçamento que vira venda no balcão.",
        state: "available",
        route: "/painel/clientes",
        proof: ["tests/e2e/merchant-sales-team.spec.ts"],
      },
    ],
  },
];

export const ALL_FUNCTIONS: SiteFunction[] = FUNCTION_GROUPS.flatMap((group) => group.items);

/** Funções que o site mostra como "Disponível". */
export const AVAILABLE_FUNCTIONS = ALL_FUNCTIONS.filter((fn) => fn.state === "available");

/** Funções que o site mostra com o selo "Em homologação". */
export const HOMOLOGATION_FUNCTIONS = ALL_FUNCTIONS.filter((fn) => fn.state === "homologation");

export const HOMOLOGATION_LABEL = "Em homologação";

export function getGroup(id: FunctionGroup["id"]): FunctionGroup {
  const found = FUNCTION_GROUPS.find((group) => group.id === id);
  if (!found) throw new Error(`Grupo de funções desconhecido: ${id}`);
  return found;
}
