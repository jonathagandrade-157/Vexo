/**
 * Árvore de navegação do painel (JON-266 F) — FONTE ÚNICA de dados do menu.
 *
 * Todo formato de menu (barra lateral A, e os formatos alternativos da F2),
 * a barra inferior do celular, a busca Ctrl+K, a trilha (breadcrumb) e as
 * abas dos módulos leem ESTA árvore. Nenhum componente tem uma lista própria
 * de destinos; a guarda `tests/unit/panel-nav-tree.test.ts` prova que todo
 * `href` aponta para uma rota que existe e que as chaves de permissão
 * existem de verdade.
 *
 * `implemented: false` marca seções que renderizam o estado "disponível em
 * breve" (`ComingSoon`) — a rota existe, nunca é um link morto.
 */
export interface NavItem {
  href: string;
  label: string;
  icon: string;
  implemented: boolean;
  /**
   * Etapa 16 §4 — chave de `features.key` (Etapa 14) que controla este item
   * por plano. Só preenchida quando existe uma feature real cadastrada.
   */
  featureKey?: string;
  /**
   * D18.4 §11 — chave de `permissions.key` (RBAC) exigida para o item
   * aparecer no menu. Sempre a mesma que a própria página exige: o menu
   * nunca inventa uma checagem nova, só reflete a da página.
   */
  requiresPermission?: string;
  /**
   * Prefixos de rota que também contam como "estou neste item" (ex.: o
   * detalhe do pedido de marketplace continua sob Pedidos).
   */
  match?: readonly string[];
  /** Palavras extras para a busca (Ctrl+K). */
  keywords?: readonly string[];
}

export interface NavGroup {
  key: NavGroupKey;
  label: string;
  icon: string;
  items: NavItem[];
}

export type NavGroupKey = "vendas" | "catalogo" | "canais" | "operacao" | "financeiro" | "configuracoes";

export const HOME_ITEM: NavItem = { href: "/painel", label: "Início", icon: "dashboard", implemented: true, keywords: ["painel do dia", "resumo"] };

export const NAV_GROUPS: NavGroup[] = [
  {
    key: "vendas",
    label: "Vendas",
    icon: "shopping_cart",
    items: [
      {
        href: "/painel/pedidos",
        label: "Pedidos",
        icon: "shopping_cart",
        implemented: true,
        match: ["/painel/canais/pedidos"],
        keywords: ["todos os canais", "mercado livre", "shopee", "site", "balcão"],
      },
      { href: "/painel/pdv", label: "PDV de balcão", icon: "point_of_sale", implemented: true, requiresPermission: "pos.operate", keywords: ["caixa", "venda no balcão"] },
      { href: "/painel/clientes", label: "Clientes", icon: "group", implemented: true, featureKey: "customers", requiresPermission: "customers.view" },
      { href: "/painel/cupons", label: "Cupons", icon: "sell", implemented: true, featureKey: "coupons", requiresPermission: "coupons.view", keywords: ["desconto"] },
      { href: "/painel/carrinhos-abandonados", label: "Carrinhos abandonados", icon: "hourglass_top", implemented: true, requiresPermission: "orders.view", keywords: ["recuperar", "lembrar", "whatsapp", "carrinho", "abandono"] },
    ],
  },
  {
    key: "catalogo",
    label: "Catálogo",
    icon: "inventory_2",
    items: [
      { href: "/painel/produtos", label: "Produtos", icon: "inventory_2", implemented: true },
      { href: "/painel/categorias", label: "Categorias", icon: "category", implemented: true, requiresPermission: "categories.view" },
      {
        href: "/painel/estoque",
        label: "Estoque",
        icon: "warehouse",
        implemented: true,
        requiresPermission: "inventory.view",
        keywords: ["contagem", "séries", "posição"],
      },
      { href: "/painel/compras", label: "Compras", icon: "move_to_inbox", implemented: true, requiresPermission: "purchases.view", keywords: ["fornecedor", "entrada"] },
    ],
  },
  {
    key: "canais",
    label: "Canais",
    icon: "storefront",
    items: [
      { href: "/painel/aparencia", label: "Loja virtual", icon: "palette", implemented: true, keywords: ["aparência", "cores", "logo", "modelo"] },
      { href: "/painel/configuracoes/dominio", label: "Domínio", icon: "language", implemented: true, requiresPermission: "settings.update", keywords: ["endereço da loja"] },
      {
        href: "/painel/canais",
        label: "Marketplaces",
        icon: "storefront",
        implemented: true,
        requiresPermission: "sales_channels.view",
        keywords: ["mercado livre", "shopee", "contas"],
      },
      { href: "/painel/canais/anuncios", label: "Anúncios", icon: "tag", implemented: true, requiresPermission: "sales_channels.view" },
      {
        href: "/painel/canais/google-instagram",
        label: "Google e Instagram",
        icon: "campaign",
        implemented: true,
        requiresPermission: "sales_channels.view",
        keywords: ["google", "merchant", "instagram", "facebook", "meta", "catálogo", "feed", "shopping"],
      },
    ],
  },
  {
    key: "operacao",
    label: "Operação",
    icon: "local_shipping",
    items: [
      { href: "/painel/expedicao", label: "Expedição", icon: "local_shipping", implemented: true, requiresPermission: "fulfillment.operate", keywords: ["etiqueta", "envio"] },
      { href: "/painel/fiscal", label: "Fiscal", icon: "receipt_long", implemented: true, requiresPermission: "fiscal.view", keywords: ["nota fiscal", "nf-e"] },
    ],
  },
  {
    key: "financeiro",
    label: "Financeiro",
    icon: "account_balance",
    items: [
      { href: "/painel/financeiro", label: "Visão geral", icon: "account_balance", implemented: true, requiresPermission: "finance.view", keywords: ["contas a pagar", "contas a receber"] },
      { href: "/painel/financeiro/conciliacao", label: "Conciliação", icon: "sync_problem", implemented: true, requiresPermission: "finance.view" },
      { href: "/painel/financeiro/margem", label: "Margem e rentabilidade", icon: "timeline", implemented: true, requiresPermission: "margin.view", keywords: ["lucro", "custo"] },
      { href: "/painel/financeiro/calculadora", label: "Calculadora de preço", icon: "sell", implemented: true, requiresPermission: "margin.view", keywords: ["preço", "lucro", "taxa", "comissão", "simular", "margem"] },
    ],
  },
  {
    key: "configuracoes",
    label: "Configurações",
    icon: "settings",
    items: [
      { href: "/painel/configuracoes", label: "Minha loja", icon: "store", implemented: true, keywords: ["endereço", "dados da loja"] },
      { href: "/painel/configuracoes/pagamentos", label: "Pagamentos", icon: "payments", implemented: true, requiresPermission: "payments.view", keywords: ["pix", "cartão"] },
      { href: "/painel/configuracoes/entrega", label: "Entrega", icon: "local_shipping", implemented: true, requiresPermission: "shipping_provider.view", keywords: ["frete", "retirada"] },
      { href: "/painel/configuracoes/filiais", label: "Filiais", icon: "location_city", implemented: true, requiresPermission: "branches.view" },
      { href: "/painel/equipe", label: "Equipe", icon: "groups", implemented: true, keywords: ["usuários", "permissões", "convites"] },
      { href: "/painel/configuracoes/erp", label: "ERP", icon: "hub", implemented: true, requiresPermission: "erp.view", match: ["/painel/configuracoes/erp"] },
      {
        href: "/painel/configuracoes/painel",
        label: "Aparência do painel",
        icon: "tune",
        implemented: true,
        keywords: ["menu", "formato do menu", "layout", "barra lateral", "tema"],
      },
      { href: "/painel/historico", label: "Histórico", icon: "history", implemented: true, requiresPermission: "settings.view", keywords: ["auditoria"] },
      { href: "/painel/suporte", label: "Suporte", icon: "help", implemented: false, keywords: ["ajuda"] },
    ],
  },
];

/** Todos os itens (início + submódulos), na ordem do menu. */
export const ALL_NAV_ITEMS: NavItem[] = [HOME_ITEM, ...NAV_GROUPS.flatMap((g) => g.items)];

/**
 * Abas dentro de um módulo (padrão de `catalog-tabs.tsx`, generalizado em
 * `ModuleTabs`). Cada aba aponta para um destino da árvore; a visibilidade da
 * aba é a do item correspondente (mesma permissão e feature).
 */
export const MODULE_TABS = {
  catalogo: [
    { key: "produtos", label: "Produtos", href: "/painel/produtos" },
    { key: "categorias", label: "Categorias", href: "/painel/categorias" },
  ],
  estoque: [
    { key: "posicao", label: "Posição", href: "/painel/estoque" },
    { key: "series", label: "Séries e garantia", href: "/painel/estoque/series" },
  ],
  financeiro: [
    { key: "geral", label: "Visão geral", href: "/painel/financeiro" },
    { key: "conciliacao", label: "Conciliação", href: "/painel/financeiro/conciliacao" },
    { key: "margem", label: "Margem e rentabilidade", href: "/painel/financeiro/margem" },
    { key: "calculadora", label: "Calculadora de preço", href: "/painel/financeiro/calculadora" },
  ],
  marketplaces: [
    { key: "contas", label: "Contas", href: "/painel/canais" },
    { key: "anuncios", label: "Anúncios", href: "/painel/canais/anuncios" },
    { key: "google", label: "Google e Instagram", href: "/painel/canais/google-instagram" },
  ],
  lojaVirtual: [
    { key: "aparencia", label: "Aparência", href: "/painel/aparencia" },
    { key: "dominio", label: "Domínio", href: "/painel/configuracoes/dominio" },
  ],
} as const;

export type ModuleTabsKey = keyof typeof MODULE_TABS;

/**
 * Barra inferior do celular: Início, Vendas, Catálogo, PDV (destaque) e Mais
 * (gaveta com todos os grupos). Vendas e Catálogo apontam para o primeiro
 * submódulo visível do grupo; PDV some para quem não tem `pos.operate`.
 */
export const MOBILE_BAR = ["home", "vendas", "catalogo", "pdv"] as const;
