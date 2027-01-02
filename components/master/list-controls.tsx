"use client";

import Link, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";

/**
 * JON-197 — controles das listas do MASTER. Filtros e busca trocam só os
 * resultados (sem voltar ao topo: `scroll: false`), mostram carregamento
 * apenas enquanto a navegação está pendente e nunca atrasam a navegação.
 */

function PendingDot() {
  const { pending } = useLinkStatus();
  // Indicação estática (sem animação contínua); some assim que a resposta chega.
  return pending ? (
    <span className="ml-1.5 inline-block font-label text-label-sm" data-testid="master-filter-pending">
      …<span className="sr-only"> carregando</span>
    </span>
  ) : null;
}

export function MasterFilterChip({ href, active, children, testId }: { href: string; active: boolean; children: ReactNode; testId?: string }) {
  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={
        active
          ? "rounded-full bg-tertiary-container px-4 py-1.5 font-label text-label-sm text-on-tertiary-container transition-colors duration-(--dur-state)"
          : "rounded-full border border-outline-variant/50 px-4 py-1.5 font-label text-label-sm text-on-surface-variant transition-colors duration-(--dur-state) hover:border-tertiary/50"
      }
      data-testid={testId}
      href={href}
      prefetch={false}
      scroll={false}
    >
      {children}
      <PendingDot />
    </Link>
  );
}

/**
 * Busca: sem JavaScript continua um GET comum; com JavaScript navega no
 * cliente sem rolar, mantém o campo e o filtro visíveis e bloqueia envio
 * repetido enquanto a busca anterior não respondeu.
 */
export function MasterSearchForm({
  action,
  defaultValue,
  hidden,
  clearHref,
  placeholder = "Buscar loja, slug ou e-mail…",
}: {
  action: string;
  defaultValue: string;
  hidden: Record<string, string | undefined>;
  clearHref: string | null;
  placeholder?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [value, setValue] = useState(defaultValue);

  return (
    <form
      action={action}
      className="flex flex-col gap-3 sm:flex-row sm:items-end"
      method="GET"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const search = new URLSearchParams();
        for (const [key, v] of Object.entries(hidden)) if (v) search.set(key, v);
        const term = value.trim().slice(0, 100);
        if (term) search.set("q", term);
        const qs = search.toString();
        startTransition(() => router.push(qs ? `${action}?${qs}` : action, { scroll: false }));
      }}
      role="search"
    >
      {Object.entries(hidden).map(([key, v]) => (v ? <input key={key} name={key} type="hidden" value={v} /> : null))}
      <div className="flex-1">
        <label className="mb-1.5 block font-label text-label-md text-on-surface-variant" htmlFor="q">
          Buscar
        </label>
        <input
          className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
          id="q"
          maxLength={100}
          name="q"
          onChange={(event) => setValue(event.target.value)}
          placeholder={placeholder}
          type="search"
          value={value}
        />
      </div>
      <div className="flex gap-3">
        <button
          aria-busy={pending}
          className="rounded-lg bg-tertiary-container px-5 py-2.5 font-label text-label-md text-on-tertiary-container transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-70"
          data-testid="master-search-submit"
          disabled={pending}
          type="submit"
        >
          {pending ? "Buscando…" : "Buscar"}
        </button>
        {clearHref ? (
          <Link
            className="rounded-lg border border-outline-variant/50 px-5 py-2.5 text-center font-label text-label-md text-on-surface-variant transition-colors hover:border-tertiary/50"
            href={clearHref}
            onClick={() => setValue("")}
            scroll={false}
          >
            Limpar
          </Link>
        ) : null}
      </div>
    </form>
  );
}

/**
 * Ao voltar do detalhe (`/master/lojas?…#loja-<id>`), rola até a linha da
 * loja e devolve o foco ao link dela — teclado e leitor de tela continuam
 * de onde saíram.
 */
export function MasterReturnFocus() {
  const done = useRef<string | null>(null);
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (!hash.startsWith("loja-") || done.current === hash) return;
    done.current = hash;
    const row = document.getElementById(hash);
    const target = row?.querySelector<HTMLElement>("a[data-row-link]");
    if (!row || !target) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    target.focus({ preventScroll: true });
  });
  return null;
}
