"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { isMenuFormat, menuFormatStorageKey, type MenuFormat } from "@/features/painel/menu-format";
import { saveMenuFormat } from "./menu-format-storage";

/**
 * Repõe o cookie do formato do menu a partir do `localStorage` quando o cookie foi apagado (ex.: "limpar
 * cookies"): sem isso o servidor voltaria ao padrão e a pessoa perderia a escolha. Só age se o cookie está
 * ausente e a cópia local existe e difere do que o servidor desenhou; depois pede ao servidor para redesenhar.
 */
export function MenuFormatSync({ userId, current }: { userId: string; current: MenuFormat }) {
  const router = useRouter();
  useEffect(() => {
    const key = menuFormatStorageKey(userId);
    if (document.cookie.split("; ").some((part) => part.startsWith(`${key}=`))) return;
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(key);
    } catch {
      return;
    }
    if (isMenuFormat(stored) && stored !== current) {
      saveMenuFormat(userId, stored);
      router.refresh();
    }
  }, [userId, current, router]);
  return null;
}
