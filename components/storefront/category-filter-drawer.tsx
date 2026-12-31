"use client";

import Link from "next/link";
import { useState } from "react";

import { LazyBottomSheet, preloadBottomSheet } from "@/components/ui/lazy-bottom-sheet";
import { IconCore as Icon } from "@/components/ui/icon-core";

export interface FilterDrawerItem {
  key: string;
  label: string;
  href: string;
  active: boolean;
}

/**
 * JON-266 (parte B) — no celular, com muitas categorias, a fileira de chips vira um botão "Filtrar" que abre uma gaveta
 * de baixo com a lista em linhas de 48 px. Cada linha é um link comum (sem JavaScript a página ainda navega pelos
 * chips do computador). O botão mostra a categoria atual.
 */
export function CategoryFilterDrawer({ items, className = "" }: { items: FilterDrawerItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const current = items.find((item) => item.active);
  return (
    <div className={className}>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className="os-press inline-flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border border-outline-variant px-4 font-label text-label-md text-on-surface"
        data-testid="results-filter-button"
        onClick={() => setOpen(true)}
        onFocus={preloadBottomSheet}
        onPointerEnter={preloadBottomSheet}
        type="button"
      >
        <span className="flex items-center gap-2">
          <Icon name="filter_list" size={18} />
          Filtrar por categoria
        </span>
        <span className="truncate text-on-surface-variant">{current?.label ?? "Todos"}</span>
      </button>
      {open ? (
        <LazyBottomSheet description="Escolha uma categoria para ver só os produtos dela." onOpenChange={setOpen} open={open} title="Categorias">
          <ul className="flex flex-col pb-2" data-testid="results-filter-list">
            {items.map((item) => (
              <li key={item.key}>
                <Link
                  aria-current={item.active ? "page" : undefined}
                  className="flex min-h-12 items-center justify-between gap-3 border-b border-outline-variant/40 font-body text-body-md text-on-surface"
                  href={item.href}
                  onClick={() => setOpen(false)}
                >
                  {item.label}
                  {item.active ? <Icon label="Categoria atual" name="check" size={18} /> : null}
                </Link>
              </li>
            ))}
          </ul>
        </LazyBottomSheet>
      ) : null}
    </div>
  );
}
