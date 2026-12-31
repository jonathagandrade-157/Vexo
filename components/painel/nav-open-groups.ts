"use client";

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import type { NavGroupKey } from "./nav-items";

const STORAGE_KEY = "os:painel:grupos-abertos";
const CHANGE_EVENT = "os:painel:grupos-abertos-mudou";

type OpenState = Partial<Record<NavGroupKey, boolean>>;

/**
 * Na primeira visita (nada guardado), Vendas e Catálogo já vêm abertos: são os dois grupos do dia a dia e é o que
 * mantém "Pedidos", "PDV", "Produtos" e "Estoque" a 1 clique, como no menu anterior. Quem abrir ou fechar algo
 * passa a ter a própria escolha guardada.
 */
const OPEN_BY_DEFAULT: readonly NavGroupKey[] = ["vendas", "catalogo"];

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function snapshot(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function parse(raw: string | null): OpenState {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as OpenState) : {};
  } catch {
    return {};
  }
}

function write(next: OpenState) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* navegador sem armazenamento: o estado vale só até recarregar */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/**
 * Quais grupos do menu estão abertos. O grupo da página atual abre sozinho
 * (também no servidor, para não piscar) e o que a pessoa abriu ou fechou fica
 * guardado neste navegador. Ao navegar para OUTRO grupo, ele abre e isso
 * também fica guardado; os demais ficam como a pessoa deixou.
 */
export function useOpenGroups(activeGroup: NavGroupKey | null) {
  const raw = useSyncExternalStore(subscribe, snapshot, () => null);
  const stored = useMemo(() => parse(raw), [raw]);

  useEffect(() => {
    if (activeGroup && stored[activeGroup] === false) write({ ...stored, [activeGroup]: true });
    // Só reage à mudança de grupo atual: fechar o grupo atual à mão não deve reabri-lo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroup]);

  const isOpen = useCallback((key: NavGroupKey) => stored[key] ?? (key === activeGroup || OPEN_BY_DEFAULT.includes(key)), [activeGroup, stored]);

  const toggle = useCallback((key: NavGroupKey) => write({ ...stored, [key]: !isOpen(key) }), [stored, isOpen]);

  return { isOpen, toggle };
}
