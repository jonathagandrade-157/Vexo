"use client";

import dynamic from "next/dynamic";

/**
 * JON-222 — a grade de cards (React Aria GridList) monta só no navegador.
 *
 * Com SSR, o GridList troca a coleção do servidor pela do cliente logo
 * depois da hidratação (react-aria CollectionBuilder: "After hydration, we
 * switch to client rendering using the portal") e isso recria TODOS os nós
 * dos cards ~50–90 ms depois de a tela ficar pronta, em toda carga completa.
 * Um toque nessa janela caía num nó que sumia, e o foco também se perderia.
 * Sem SSR, a grade monta uma vez só, já interativa; até lá aparece um
 * esqueleto que não aceita toque. O router.refresh (tempo real e reserva de
 * 30 s) não recria os cards: as chaves são os ids dos produtos.
 */
export const CatalogGridClient = dynamic(() => import("./catalog-grid").then((m) => m.CatalogGrid), {
  ssr: false,
  loading: CatalogGridSkeleton,
});

function CatalogGridSkeleton() {
  return (
    <div aria-busy="true" className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-1 min-[900px]:grid-cols-2 xl:grid-cols-3" data-testid="catalog-grid-loading">
      <span className="sr-only" role="status">
        Carregando produtos…
      </span>
      {Array.from({ length: 6 }, (_, i) => (
        <div aria-hidden="true" className="h-40 animate-pulse rounded-panel border border-line bg-panel motion-reduce:animate-none" key={i} />
      ))}
    </div>
  );
}
