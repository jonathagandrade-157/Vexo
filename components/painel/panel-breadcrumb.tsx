"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { buildBreadcrumb } from "@/features/painel/nav-model";

/** Trilha "Vendas / Pedidos" no topo do conteúdo, lida da mesma árvore do menu. Some no Início. */
export function PanelBreadcrumb() {
  const pathname = usePathname();
  const crumbs = buildBreadcrumb(pathname);
  if (crumbs.length === 0) return null;
  // Numa tela de detalhe (ex.: um pedido) o módulo vira link de volta; só na tela do módulo ele é a página atual.
  const deep = pathname !== crumbs.at(-1)?.href;
  return (
    <nav aria-label="Trilha de navegação" className="mb-4 print:hidden" data-testid="panel-breadcrumb">
      <ol className="flex items-center gap-2 font-label text-label-md text-fg-muted">
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1 && !deep;
          return (
            <li className="flex items-center gap-2" key={crumb.label}>
              {index > 0 ? <span aria-hidden="true">/</span> : null}
              {crumb.href && !last ? (
                <Link className="hover:text-fg" href={crumb.href}>
                  {crumb.label}
                </Link>
              ) : (
                <span aria-current={last ? "page" : undefined} className={last ? "text-fg" : undefined}>
                  {crumb.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
