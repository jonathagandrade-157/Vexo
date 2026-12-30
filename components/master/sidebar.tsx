"use client";

import Link from "next/link";

import { MasterNavList } from "@/components/master/nav-list";
import { LogoutButton } from "@/components/painel/logout-button";

/**
 * Shell visual próprio do MASTER (prompt §33: "não copiar o layout do
 * storefront/painel do lojista... deve ficar visualmente claro que MASTER
 * = administração da plataforma") — mesma base técnica (tokens Tailwind
 * já existentes), acento `tertiary` (âmbar) em vez de `primary` (roxo, já
 * é a identidade do painel do lojista), única diferença estrutural real.
 */
export function MasterSidebar({ adminRole }: { adminRole: string }) {
  return (
    <nav aria-label="Menu MASTER" className="fixed left-0 top-0 hidden h-screen w-[260px] flex-col border-r border-outline-variant bg-surface-container-lowest py-unit md:flex">
      <div className="mb-8 mt-4 flex items-center gap-3 px-gutter">
        <div className="flex h-8 w-8 items-center justify-center rounded bg-tertiary-container text-white">
          <span className="material-symbols-outlined text-[20px]">shield_person</span>
        </div>
        <div className="min-w-0">
          <h1 className="font-headline text-headline-md font-bold tracking-tight text-tertiary">Only Seller MASTER</h1>
          <p className="truncate font-label text-label-sm text-on-surface-variant">{adminRole}</p>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-unit">
        <MasterNavList />
      </div>

      <div className="mt-auto space-y-4 px-unit">
        <Link
          className="flex items-center gap-3 rounded-lg px-3 py-2 font-medium text-on-surface-variant transition-colors duration-200 hover:bg-surface-container-high hover:text-on-surface"
          href="/painel"
        >
          <span className="material-symbols-outlined">arrow_back</span>
          <span className="font-label text-label-md">Voltar ao painel</span>
        </Link>
        <ul className="space-y-1">
          <li>
            <LogoutButton variant="nav" />
          </li>
        </ul>
      </div>
    </nav>
  );
}
