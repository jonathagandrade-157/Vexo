import "server-only";

import { cookies } from "next/headers";

import { accentStorageKey, parseAccentChoice, type AccentArea, type AccentChoice } from "./accent";

/**
 * Paleta de destaque desta pessoa (cookie com o id dela e a área no nome). Lida no servidor, então o primeiro
 * quadro já sai na cor certa e a cor padrão nunca "pisca". Valor ausente, inválido ou adulterado vira o vermelho
 * padrão; "minha loja" só vale no painel do lojista e quando a loja tem cor principal válida.
 */
export async function getAccentChoice(area: AccentArea, userId: string, storeColor: string | null): Promise<AccentChoice> {
  const store = await cookies();
  return parseAccentChoice(store.get(accentStorageKey(area, userId))?.value, { storeColor, allowStore: area === "painel" });
}
