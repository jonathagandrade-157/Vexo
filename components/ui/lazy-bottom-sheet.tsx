"use client";

import dynamic from "next/dynamic";

/** A gaveta (vaul + Radix Dialog, ~26 KB gzip) só baixa quando alguém abre: fora do JavaScript inicial da página. */
export const LazyBottomSheet = dynamic(() => import("./bottom-sheet"), { ssr: false });

/** Pré-carrega ao passar o dedo ou o foco no botão que abre, para a primeira abertura não esperar a rede. */
export function preloadBottomSheet() {
  void import("./bottom-sheet");
}
