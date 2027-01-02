import "server-only";

import { cookies } from "next/headers";

import { accentStorageKey, bgTintStorageKey, parseAccentChoice, parseBgTint, type AccentArea, type AccentChoice, type BgTint } from "./accent";
import { getPlatformDefaultAccent } from "./platform-accent";

/**
 * Paleta de destaque desta pessoa (cookie com o id dela e a área no nome). Lida no servidor, então o primeiro
 * quadro já sai na cor certa e a cor padrão nunca "pisca". Valor ausente, inválido ou adulterado vira a paleta padrão
 * da plataforma (definida pelo MASTER; vermelho Only Seller se não houver); a escolha da pessoa sempre vence.
 * "minha loja" só vale no painel do lojista e quando a loja tem cor principal válida.
 */
export async function getAccentChoice(area: AccentArea, userId: string, storeColor: string | null): Promise<AccentChoice> {
  const store = await cookies();
  const fallback = await getPlatformDefaultAccent(area);
  return parseAccentChoice(store.get(accentStorageKey(area, userId))?.value, { storeColor, allowStore: area === "painel", fallback });
}

/**
 * Fundo desta pessoa (neutro ou toque leve), lido do cookie no servidor como a paleta: sem JavaScript e sem piscar.
 * `allowed=false` (o plano da loja não libera, ou o MASTER desligou) força o neutro, mesmo com cookie "soft".
 */
export async function getBgTint(area: AccentArea, userId: string, allowed: boolean): Promise<BgTint> {
  if (!allowed) return "neutral";
  const store = await cookies();
  return parseBgTint(store.get(bgTintStorageKey(area, userId))?.value);
}
