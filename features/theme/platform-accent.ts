import "server-only";

import { cache } from "react";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { DEFAULT_ACCENT, PLATFORM_ACCENT_KEYS, isAccentPresetId, type AccentArea, type AccentPresetId } from "./accent";

/**
 * Paleta padrão da plataforma para uma área (definida pelo MASTER em `platform_settings`). Quem ainda não escolheu
 * a própria herda esta. Nunca quebra a tela: sem a tabela (antes da janela), sem linha, valor desconhecido ou erro
 * de leitura, vale o vermelho Only Seller. A leitura usa a sessão da pessoa (a RLS libera leitura a autenticados).
 */
export const getPlatformDefaultAccent = cache(async (area: AccentArea): Promise<AccentPresetId> => {
  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.from("platform_settings").select("value").eq("key", PLATFORM_ACCENT_KEYS[area]).maybeSingle();
    if (error) return DEFAULT_ACCENT;
    const value = (data as { value?: unknown } | null)?.value;
    return isAccentPresetId(value) ? value : DEFAULT_ACCENT;
  } catch {
    return DEFAULT_ACCENT;
  }
});
