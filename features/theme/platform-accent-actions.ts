"use server";

import { revalidatePath } from "next/cache";

import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { PLATFORM_ACCENT_KEYS, isAccentPresetId, type AccentArea } from "./accent";

export type PlatformAccentState = { status: "idle" } | { status: "success"; message: string } | { status: "error"; message: string };

/**
 * O MASTER define a paleta de destaque padrão de uma área (painel do lojista ou master). A autoridade real é a RLS
 * de `platform_settings` (só `private.is_platform_master()` escreve); a checagem aqui só dá a mensagem certa.
 * Antes da janela de migration a tabela não existe: avisa isso em vez de falhar sem explicação.
 */
export async function setPlatformAccentAction(_prev: PlatformAccentState, formData: FormData): Promise<PlatformAccentState> {
  const area = formData.get("area");
  const value = formData.get("value");
  if ((area !== "painel" && area !== "master") || !isAccentPresetId(value)) {
    return { status: "error", message: "Escolha uma das paletas da lista." };
  }
  const admin = await getCurrentPlatformAdmin();
  if (!admin) return { status: "error", message: "Acesso restrito à equipe Only Seller." };
  if (admin.role !== "MASTER") return { status: "error", message: "Só o MASTER pode mudar a paleta padrão." };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("platform_settings").upsert({ key: PLATFORM_ACCENT_KEYS[area as AccentArea], value }, { onConflict: "key" });
  if (error) {
    const missing = error.code === "PGRST205" || error.code === "42P01";
    return { status: "error", message: missing ? "Disponível depois da janela de migration: a tabela de configurações ainda não existe." : "Não foi possível salvar a paleta padrão. Tente novamente." };
  }
  revalidatePath("/master/configuracoes");
  return { status: "success", message: "Paleta padrão salva. Quem ainda não escolheu a própria passa a usar esta." };
}
