"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { accentStorageKey, bgTintStorageKey, parseAccentChoice, parseBgTint, type AccentArea, type AccentChoice, type BgTint } from "@/features/theme/accent";
import { saveAccent, saveBgTint } from "./accent-storage";

/**
 * Repõe o cookie da paleta a partir do `localStorage` quando o cookie foi apagado (ex.: "limpar cookies"): sem
 * isso o servidor voltaria ao vermelho padrão e a pessoa perderia a escolha. Só age se o cookie está ausente e a
 * cópia local é válida e difere do que o servidor desenhou; depois pede ao servidor para redesenhar.
 */
export function AccentSync({ area, userId, current, storeColor, tint = "neutral", tintAllowed = false }: { area: AccentArea; userId: string; current: AccentChoice; storeColor: string | null; tint?: BgTint; tintAllowed?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    let refresh = false;
    // Fundo (J-3): mesma reposição, só quando o plano libera e a cópia local diz "soft".
    const tintKey = bgTintStorageKey(area, userId);
    if (tintAllowed && !document.cookie.split("; ").some((part) => part.startsWith(`${tintKey}=`))) {
      try {
        const storedTint = window.localStorage.getItem(tintKey);
        if (storedTint === "soft" && parseBgTint(storedTint) !== tint) {
          saveBgTint(area, userId, "soft");
          refresh = true;
        }
      } catch {
        /* sem armazenamento */
      }
    }
    const key = accentStorageKey(area, userId);
    if (document.cookie.split("; ").some((part) => part.startsWith(`${key}=`))) {
      if (refresh) router.refresh();
      return;
    }
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(key);
    } catch {
      if (refresh) router.refresh();
      return;
    }
    const parsed = parseAccentChoice(stored, { storeColor, allowStore: area === "painel" });
    if (stored === parsed && parsed !== current) {
      saveAccent(area, userId, parsed);
      refresh = true;
    }
    if (refresh) router.refresh();
  }, [area, userId, current, storeColor, router, tint, tintAllowed]);
  return null;
}
