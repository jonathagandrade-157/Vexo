"use client";

import dynamic from "next/dynamic";

/**
 * "Ao vivo" carregado só no navegador, depois da primeira pintura. O cliente do Supabase com Realtime pesa centenas
 * de KB; telas que não precisam dele para aparecer (lista de Pedidos) o buscam à parte em vez de pesar na primeira carga.
 */
export const LiveRefreshLazy = dynamic(() => import("./live-refresh").then((mod) => mod.LiveRefresh), { ssr: false });
