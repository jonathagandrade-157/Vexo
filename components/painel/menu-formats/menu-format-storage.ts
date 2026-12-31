import { menuFormatStorageKey, type MenuFormat } from "@/features/painel/menu-format";

/** Grava a escolha no cookie (o servidor lê) e no localStorage (repõe o cookie se ele sumir). Só no navegador. */
export function saveMenuFormat(userId: string, format: MenuFormat) {
  const key = menuFormatStorageKey(userId);
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${key}=${format}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  try {
    window.localStorage.setItem(key, format);
  } catch {
    /* navegador sem armazenamento: o cookie sozinho basta */
  }
}
