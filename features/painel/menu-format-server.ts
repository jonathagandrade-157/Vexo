import "server-only";

import { cookies } from "next/headers";

import { menuFormatStorageKey, parseMenuFormat, type MenuFormat } from "./menu-format";

/** Formato escolhido por esta pessoa (cookie com o id dela no nome); sem escolha, o padrão A. */
export async function getMenuFormat(userId: string): Promise<MenuFormat> {
  const store = await cookies();
  return parseMenuFormat(store.get(menuFormatStorageKey(userId))?.value);
}
