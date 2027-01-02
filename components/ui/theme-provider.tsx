"use client";

import { useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";

import {
  isThemePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ResolvedTheme,
  type ThemePreference,
} from "@/features/theme/theme";

interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setPreference: (preference: ThemePreference) => void;
}

const THEME_CHANGE_EVENT = "vexo-theme-change";
const SERVER_THEME_SNAPSHOT = "system:dark";

function systemPrefersDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function applyTheme(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference, systemPrefersDark());
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  return resolved;
}

function getThemeSnapshot(): string {
  const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
  const preference = isThemePreference(stored) ? stored : "system";
  return `${preference}:${resolveTheme(preference, systemPrefersDark())}`;
}

function subscribeToTheme(onStoreChange: () => void): () => void {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(THEME_CHANGE_EVENT, onStoreChange);
  media.addEventListener("change", onStoreChange);

  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(THEME_CHANGE_EVENT, onStoreChange);
    media.removeEventListener("change", onStoreChange);
  };
}

function setThemePreference(nextPreference: ThemePreference): void {
  window.localStorage.setItem(THEME_STORAGE_KEY, nextPreference);
  applyTheme(nextPreference);
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

function parseSnapshot(snapshot: string): { preference: ThemePreference; resolvedTheme: ResolvedTheme } {
  const [storedPreference, storedResolvedTheme] = snapshot.split(":");
  return {
    preference: isThemePreference(storedPreference) ? storedPreference : "system",
    resolvedTheme: storedResolvedTheme === "light" ? "light" : "dark",
  };
}

/**
 * Aplica o tema no <html> e mais nada: NÃO expõe contexto. Um contexto aqui mudaria de valor logo depois da
 * hidratação (o snapshot do servidor é fixo em "system:dark" e o do navegador pode ser "system:light") e, como o
 * React não sabe quem consome o contexto dentro de um <Suspense> ainda não hidratado, ele marca essa fronteira como
 * "atualizada", abandona a hidratação dela e a refaz no cliente: o esqueleto volta por alguns quadros e o conteúdo de
 * baixo pula duas vezes (CLS em /painel, visto no rollout-replica). Sem contexto, a troca de tema re-renderiza só
 * quem assina o store (`useTheme`); `children` mantém a identidade e o React não toca no resto da página.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const snapshot = useSyncExternalStore(subscribeToTheme, getThemeSnapshot, () => SERVER_THEME_SNAPSHOT);
  const { preference, resolvedTheme } = parseSnapshot(snapshot);

  useLayoutEffect(() => {
    applyTheme(preference);
  }, [preference, resolvedTheme]);

  return <>{children}</>;
}

export function useTheme(): ThemeContextValue {
  const snapshot = useSyncExternalStore(subscribeToTheme, getThemeSnapshot, () => SERVER_THEME_SNAPSHOT);
  const { preference, resolvedTheme } = parseSnapshot(snapshot);
  return { preference, resolvedTheme, setPreference: setThemePreference };
}
