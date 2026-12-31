/**
 * Formato do menu do painel (JON-266 F2) — preferência de cada pessoa.
 *
 * A = barra lateral com grupos (padrão), B = trilho de ícones + submenu, C = grupos na barra de cima com os
 * submódulos como abas. Os três leem a MESMA árvore de `nav-items`; só muda o desenho.
 *
 * Onde fica a escolha: cookie (o servidor precisa dele para desenhar o formato certo já no primeiro quadro) e
 * `localStorage` (cópia que repõe o cookie se ele for apagado), os dois com o id da pessoa no nome, então duas
 * pessoas no mesmo navegador não trocam de formato entre si. Sem coluna nem migration: guardar no banco espera a
 * janela de migrations (registrado na entrega do JON-266 F2).
 */
export const MENU_FORMATS = ["a", "b", "c"] as const;
export type MenuFormat = (typeof MENU_FORMATS)[number];
export const DEFAULT_MENU_FORMAT: MenuFormat = "a";

export const MENU_FORMAT_COPY: Record<MenuFormat, { name: string; description: string }> = {
  a: { name: "Barra lateral", description: "Grupos que abrem e fecham, tudo numa lista só." },
  b: { name: "Trilho e submenu", description: "Ícones à esquerda e, ao lado, os itens do grupo com contadores." },
  c: { name: "Barra no topo", description: "Grupos em cima e os itens do grupo como abas. Mais espaço para o conteúdo." },
};

export function isMenuFormat(value: unknown): value is MenuFormat {
  return typeof value === "string" && (MENU_FORMATS as readonly string[]).includes(value);
}

/** Valor desconhecido, vazio ou adulterado vira o padrão (A): nunca quebra o painel. */
export function parseMenuFormat(value: string | null | undefined): MenuFormat {
  return isMenuFormat(value) ? value : DEFAULT_MENU_FORMAT;
}

/** Só caracteres seguros no nome do cookie/chave: o id da sessão é um uuid, mas nada de fora entra sem filtro. */
export function menuFormatStorageKey(userId: string): string {
  return `os_menu_${userId.replace(/[^a-zA-Z0-9-]/g, "")}`;
}
