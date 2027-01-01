import "server-only";

import { formatBrasilia } from "@/lib/date/brasilia";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface ActiveSession {
  id: string;
  device: string;
  lastSeen: string;
  current: boolean;
}

/** "Chrome em Windows" a partir do user agent; sem IP e sem token na tela (só o que a pessoa reconhece). */
export function describeDevice(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Navegador";
  const system = /Android/.test(ua) ? "Android" : /iPhone|iPad|iOS/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : null;
  return system ? `${browser} em ${system}` : browser;
}

/** Sessões abertas da PRÓPRIA conta (função `list_my_sessions`, rascunho da janela). `null` = ainda não disponível neste banco. */
export async function listMySessions(): Promise<ActiveSession[] | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("list_my_sessions");
  if (error || !Array.isArray(data)) return null;
  return (data as { id: string; updated_at: string; user_agent: string | null; is_current: boolean }[]).map((row) => ({
    id: row.id,
    device: describeDevice(row.user_agent),
    lastSeen: formatBrasilia(row.updated_at),
    current: row.is_current,
  }));
}
