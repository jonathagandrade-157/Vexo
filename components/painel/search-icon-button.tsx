"use client";

import { Icon } from "@/components/ui/icon";
import { openPanelSearch } from "./panel-search-events";

/** Ícone de busca do cabeçalho (celular; no desktop a busca fica no topo do menu). */
export function SearchIconButton() {
  return (
    <button
      aria-label="Buscar tudo"
      className="flex h-11 w-11 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-raised hover:text-fg md:hidden"
      data-testid="header-search"
      onClick={openPanelSearch}
      type="button"
    >
      <Icon name="search" size={20} />
    </button>
  );
}
