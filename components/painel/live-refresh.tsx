"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export type LiveTopic = "sales" | "stock";

type LiveState = "connecting" | "live" | "fallback";

/**
 * Atualiza a tela assim que a loja tem venda ou mudança de estoque.
 *
 * - Tempo real: assina public.live_signals da loja pelo Supabase Realtime
 *   (a RLS só entrega o tópico a quem pode vê-lo). Cada sinal dispara um
 *   router.refresh(), que busca de novo só o que o servidor renderiza.
 * - Reserva: a cada `fallbackMs` (30 s) com a aba visível, e na hora em que
 *   a aba volta a ficar visível. Garante o teto mesmo se o tempo real cair.
 *
 * O sinal não carrega valores nem dados de cliente: o número exibido sempre
 * vem do servidor, com as permissões de quem está vendo.
 */
export function LiveRefresh({
  tenantId,
  topics,
  fallbackMs = 30_000,
  showStatus = true,
}: {
  tenantId: string;
  topics: LiveTopic[];
  fallbackMs?: number;
  showStatus?: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<LiveState>("connecting");
  const topicKey = [...topics].sort().join(",");

  useEffect(() => {
    const wanted = new Set(topicKey.split(","));
    let pending: ReturnType<typeof setTimeout> | null = null;
    const refreshSoon = () => {
      // Vários sinais na mesma transação (um lote de pedidos) viram um só refresh.
      if (pending !== null) return;
      pending = setTimeout(() => {
        pending = null;
        router.refresh();
      }, 300);
    };

    let timer: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      if (timer === null) timer = setInterval(() => router.refresh(), fallbackMs);
    };
    const stopPolling = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        router.refresh();
        startPolling();
      } else {
        stopPolling();
      }
    };
    if (document.visibilityState === "visible") startPolling();
    document.addEventListener("visibilitychange", onVisibility);

    let cancelled = false;
    let cleanupRealtime: (() => void) | null = null;
    const connect = async () => {
      const supabase = createSupabaseBrowserClient();
      // A RLS do Realtime avalia o token do usuário. Sem passá-lo antes de
      // assinar, o canal entra como anônimo: fica "inscrito" e nada chega.
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("sem sessão");
      await supabase.realtime.setAuth(token);
      if (cancelled) return;
      const channel = supabase
        .channel(`live:${tenantId}:${topicKey}`)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "live_signals", filter: `tenant_id=eq.${tenantId}` },
          (payload) => {
            const row = (payload.new ?? {}) as { topic?: string };
            if (row.topic && wanted.has(row.topic)) refreshSoon();
          },
        )
        .subscribe((status) => {
          if (status === "SUBSCRIBED") setState("live");
          else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") setState("fallback");
        });
      // Token renovado pelo Auth: o Realtime passa a usar o novo.
      const { data: auth } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session?.access_token) void supabase.realtime.setAuth(session.access_token);
      });
      cleanupRealtime = () => {
        auth.subscription.unsubscribe();
        void supabase.removeChannel(channel);
      };
      // Desmontou enquanto conectava: desfaz já.
      if (cancelled) cleanupRealtime();
    };
    connect().catch(() => {
      // Sem configuração do Supabase no navegador ou sem sessão: fica a reserva.
      if (!cancelled) setState("fallback");
    });

    return () => {
      cancelled = true;
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibility);
      if (pending !== null) clearTimeout(pending);
      cleanupRealtime?.();
    };
  }, [router, tenantId, topicKey, fallbackMs]);

  if (!showStatus) return null;
  return (
    <span
      aria-live="polite"
      className="inline-flex items-center gap-1.5 font-label text-label-sm text-on-surface-variant"
      data-state={state}
      data-testid="live-status"
    >
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${state === "live" ? "bg-primary" : "bg-outline-variant"}`} />
      {state === "live" ? "Ao vivo" : state === "connecting" ? "Conectando…" : `Atualiza a cada ${Math.round(fallbackMs / 1000)} s`}
    </span>
  );
}
