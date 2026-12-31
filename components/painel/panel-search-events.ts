/** Abre a busca rápida (Ctrl+K) de qualquer botão, sem acoplar os componentes. */
export const OPEN_PANEL_SEARCH_EVENT = "os:open-panel-search";

export function openPanelSearch(): void {
  window.dispatchEvent(new Event(OPEN_PANEL_SEARCH_EVENT));
}
