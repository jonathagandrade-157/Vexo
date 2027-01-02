"use client";

import Link from "next/link";

import { MasterNavList } from "@/components/master/nav-list";
import { Logo } from "@/components/brand/logo";
import { LogoutButton } from "@/components/painel/logout-button";
import { Icon } from "@/components/ui/icon";

/**
 * Shell visual próprio do MASTER (prompt §33: "não copiar o layout do
 * storefront/painel do lojista... deve ficar visualmente claro que MASTER
 * = administração da plataforma") — mesma base técnica (tokens Tailwind
 * já existentes), acento `tertiary` (âmbar) em vez de `primary` (roxo, já
 * é a identidade do painel do lojista), única diferença estrutural real.
 */
export function MasterSidebar({ adminRole, isMaster = false }: { adminRole: string; isMaster?: boolean }) {
  return (
    <nav aria-label="Menu MASTER" className="fixed left-0 top-0 hidden h-screen w-[260px] flex-col border-r border-outline-variant bg-surface-container-lowest py-unit md:flex">
      <div className="mb-8 mt-4 px-gutter" data-testid="master-brand">
        <div className="flex items-center gap-2">
          <Logo height={24} variant="full" />
          <span className="rounded-full border border-line px-2 py-0.5 font-label text-label-sm font-semibold text-fg-muted">MASTER</span>
        </div>
        <p className="mt-2 truncate font-label text-label-sm text-on-surface-variant">{adminRole}</p>
      </div>

      <div className="flex-1 overflow-y-auto px-unit">
        <MasterNavList isMaster={isMaster} />
      </div>

      <div className="mt-auto space-y-4 px-unit">
        <Link
          className="flex items-center gap-3 rounded-lg px-3 py-2 font-medium text-on-surface-variant transition-colors duration-(--dur-enter) hover:bg-surface-container-high hover:text-on-surface"
          href="/painel"
        >
          <Icon name="arrow_back" size={24} />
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
