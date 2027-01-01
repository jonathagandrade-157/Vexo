"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { accentStorageKey, parseAccentChoice, type AccentArea, type AccentChoice } from "@/features/theme/accent";
import { saveAccent } from "./accent-storage";

/**
 * Repõe o cookie da paleta a partir do `localStorage` quando o cookie foi apagado (ex.: "limpar cookies"): sem
 * isso o servidor voltaria ao vermelho padrão e a pessoa perderia a escolha. Só age se o cookie está ausente e a
 * cópia local é válida e difere do que o servidor desenhou; depois pede ao servidor para redesenhar.
 */
export function AccentSync({ area, userId, current, storeColor }: { area: AccentArea; userId: string; current: AccentChoice; storeColor: string | null }) {
  const router = useRouter();
  useEffect(() => {
    const key = accentStorageKey(area, userId);
    if (document.cookie.split("; ").some((part) => part.startsWith(`${key}=`))) return;
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(key);
    } catch {
      return;
    }
    const parsed = parseAccentChoice(stored, { storeColor, allowStore: area === "painel" });
    if (stored === parsed && parsed !== current) {
      saveAccent(area, userId, parsed);
      router.refresh();
    }
  }, [area, userId, current, storeColor, router]);
  return null;
}
