import { accentStorageKey, type AccentArea, type AccentChoice } from "@/features/theme/accent";

/** Grava a escolha no cookie (o servidor lê) e no localStorage (repõe o cookie se ele sumir). Só no navegador. */
export function saveAccent(area: AccentArea, userId: string, choice: AccentChoice) {
  const key = accentStorageKey(area, userId);
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${key}=${choice}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  try {
    window.localStorage.setItem(key, choice);
  } catch {
    /* navegador sem armazenamento: o cookie sozinho basta */
  }
}
