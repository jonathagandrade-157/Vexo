import { accentStorageKey, bgTintStorageKey, type AccentArea, type AccentChoice, type BgTint } from "@/features/theme/accent";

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

/** Mesmo esquema da paleta (cookie que o servidor lê + cópia local), para o fundo: neutro ou toque leve. */
export function saveBgTint(area: AccentArea, userId: string, tint: BgTint) {
  const key = bgTintStorageKey(area, userId);
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${key}=${tint}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  try {
    window.localStorage.setItem(key, tint);
  } catch {
    /* só o cookie */
  }
}
