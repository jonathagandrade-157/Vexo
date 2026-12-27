/**
 * Itens de navegação do painel — extraídos de `vexo_dashboard_principal_*`
 * (Stitch), mesmos ícones/rótulos/ordem. `implemented: false` marca as
 * seções que pertencem a etapas futuras (clientes, marketing, IA,
 * suporte) — a rota existe de verdade e renderiza um estado "disponível
 * em breve" (`ComingSoon`), nunca um link morto (arquitetura §8 Etapa
 * 5: "não possuir botão sem ação"). Pedidos passou a `true` na Etapa 13.
 */
export interface NavItem {
  href: string;
  label: string;
  icon: string;
  implemented: boolean;
  /**
   * Etapa 16 §4 — chave de `features.key` (Etapa 14) que controla este
   * item por plano. Só preenchida quando existe uma feature real
   * correspondente já cadastrada (prompt §16: "não inventar
   * funcionalidades que ainda não existem") — "Marketing" não tem uma
   * feature própria no catálogo hoje, então fica sem essa checagem, como
   * sempre esteve.
   */
  featureKey?: string;
  /**
   * D18.4 §11 — chave de `permissions.key` (RBAC, Etapa 2) exigida para o
   * item aparecer no menu. Só preenchida quando o item já é gated na
   * própria página por uma permission real (mesmo princípio de
   * `featureKey`: nunca inventa uma checagem nova aqui) — itens existentes
   * como "Equipe" continuam sem este campo de propósito (D18.4 "não
   * alterar itens existentes"), mesmo hoje sendo gated por `team.view`/
   * `team.manage` dentro da própria página.
   */
  requiresPermission?: string;
}

export const MAIN_NAV_ITEMS: NavItem[] = [
  { href: "/painel", label: "Início", icon: "dashboard", implemented: true },
  { href: "/painel/pedidos", label: "Pedidos", icon: "shopping_cart", implemented: true },
  { href: "/painel/produtos", label: "Produtos", icon: "inventory_2", implemented: true },
  { href: "/painel/canais", label: "Canais de venda", icon: "storefront", implemented: true, requiresPermission: "sales_channels.view" },
  { href: "/painel/pdv", label: "PDV de balcão", icon: "point_of_sale", implemented: true, requiresPermission: "pos.operate" },
  { href: "/painel/compras", label: "Compras", icon: "move_to_inbox", implemented: true, requiresPermission: "purchases.view" },
  { href: "/painel/expedicao", label: "Expedição", icon: "local_shipping", implemented: true, requiresPermission: "fulfillment.operate" },
  { href: "/painel/estoque", label: "Estoque", icon: "warehouse", implemented: true, requiresPermission: "inventory.view" },
  { href: "/painel/financeiro", label: "Financeiro", icon: "account_balance", implemented: true, requiresPermission: "finance.view" },
  { href: "/painel/fiscal", label: "Fiscal", icon: "receipt_long", implemented: true, requiresPermission: "fiscal.view" },
  { href: "/painel/clientes", label: "Clientes", icon: "group", implemented: true, featureKey: "customers", requiresPermission: "customers.view" },
  { href: "/painel/cupons", label: "Cupons", icon: "sell", implemented: true, featureKey: "coupons", requiresPermission: "coupons.view" },
  { href: "/painel/marketing", label: "Marketing", icon: "campaign", implemented: false },
  { href: "/painel/aparencia", label: "Aparência", icon: "palette", implemented: true },
  { href: "/painel/equipe", label: "Equipe", icon: "groups", implemented: true },
  { href: "/painel/historico", label: "Histórico", icon: "history", implemented: true, requiresPermission: "settings.view" },
  { href: "/painel/configuracoes", label: "Configurações", icon: "settings", implemented: true },
];

/**
 * Bottom nav do mobile — só os 4 itens que o Stitch mostra nessa largura
 * (`vexo_dashboard_principal_mobile`), não a lista inteira do sidebar.
 * Sprint 1 — Fase B3: referenciados por `href` (não por posição em
 * `MAIN_NAV_ITEMS`) — a inserção de "Aparência" deslocou os índices, e um
 * lookup por posição quebraria de novo na próxima reordenação.
 */
export const MOBILE_NAV_ITEMS: NavItem[] = ["/painel", "/painel/pedidos", "/painel/produtos", "/painel/configuracoes"].map(
  (href) => MAIN_NAV_ITEMS.find((item) => item.href === href)!,
);

export const AI_SPARK_ITEM: NavItem = {
  href: "/painel/vexo-ai",
  label: "Vexo AI Spark",
  icon: "auto_awesome",
  implemented: false,
  featureKey: "vexo_ai",
};

export const SUPPORT_ITEM: NavItem = {
  href: "/painel/suporte",
  label: "Suporte",
  icon: "help",
  implemented: false,
};
