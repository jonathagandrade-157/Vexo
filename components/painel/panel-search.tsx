"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { Icon } from "@/components/ui/icon";
import { searchPanelAction, type PanelSearchHit } from "@/features/painel/global-search";
import { searchDestinations } from "@/features/painel/nav-model";
import { OPEN_PANEL_SEARCH_EVENT } from "./panel-search-events";

interface ResultRow {
  key: string;
  href: string;
  title: string;
  detail: string;
  icon: string;
}

const HIT_ICON: Record<PanelSearchHit["kind"], string> = { produto: "inventory_2", pedido: "shopping_cart", cliente: "group" };

/**
 * Busca rápida (Ctrl+K / ⌘K): vai para qualquer submódulo que o usuário possa
 * ver (mesma árvore e mesmas permissões do menu) e procura produto, pedido e
 * cliente da própria loja no servidor (tenant da sessão, limite por fonte).
 * Usa o `<dialog>` nativo: foco preso, Esc fecha, sem biblioteca.
 */
export function PanelSearch({ grantedPermissions }: { grantedPermissions: string[] }) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  // Resposta do servidor, ligada ao termo que a gerou: termo diferente do atual = ainda buscando.
  const [response, setResponse] = useState<{ term: string; hits: PanelSearchHit[]; failed: boolean }>({ term: "", hits: [], failed: false });
  const term = query.trim();
  const answered = term.length >= 2 && response.term === term;
  const failed = answered && response.failed;
  const answeredHits = answered ? response.hits : null;
  const searching = term.length >= 2 && !answered;
  const [active, setActive] = useState(0);
  const granted = useMemo(() => new Set(grantedPermissions), [grantedPermissions]);

  useEffect(() => {
    const open = () => {
      const dialog = dialogRef.current;
      if (!dialog || dialog.open) return;
      setQuery("");
      setActive(0);
      dialog.showModal();
      inputRef.current?.focus();
    };
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_PANEL_SEARCH_EVENT, open);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_PANEL_SEARCH_EVENT, open);
    };
  }, []);

  // Busca no servidor com espera curta; uma consulta nova descarta a resposta da anterior.
  useEffect(() => {
    if (term.length < 2) return;
    let stale = false;
    const timer = window.setTimeout(async () => {
      let next: { term: string; hits: PanelSearchHit[]; failed: boolean };
      try {
        const result = await searchPanelAction({ query: term });
        next = { term, hits: result.ok ? result.hits : [], failed: !result.ok };
      } catch {
        next = { term, hits: [], failed: true };
      }
      if (!stale) setResponse(next);
    }, 180);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [term]);

  const rows: ResultRow[] = useMemo(
    () => [
      ...searchDestinations(query, granted).map(({ item, groupLabel }) => ({
        key: `d:${item.href}`,
        href: item.href,
        title: item.label,
        detail: groupLabel ?? "Painel",
        icon: item.icon,
      })),
      ...(answeredHits ?? []).map((hit) => ({ key: `h:${hit.kind}:${hit.id}`, href: hit.href, title: hit.title, detail: hit.detail, icon: HIT_ICON[hit.kind] })),
    ],
    [query, granted, answeredHits],
  );
  const current = Math.min(active, Math.max(rows.length - 1, 0));

  function go(row: ResultRow | undefined) {
    if (!row) return;
    dialogRef.current?.close();
    router.push(row.href);
  }

  function onInputKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current + 1) % Math.max(rows.length, 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current - 1 + rows.length) % Math.max(rows.length, 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(rows[current]);
    }
  }

  return (
    <dialog
      aria-label="Buscar tudo"
      className="m-auto mt-[12vh] w-[min(36rem,calc(100vw-2rem))] rounded-dialog border border-line bg-panel p-0 text-fg backdrop:bg-black/50"
      data-testid="panel-search"
      onClick={(event) => {
        if (event.target === dialogRef.current) dialogRef.current?.close();
      }}
      ref={dialogRef}
    >
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Icon className="text-fg-muted" name="search" size={18} />
        <input
          aria-activedescendant={rows[current] ? `${listId}-${current}` : undefined}
          aria-controls={listId}
          aria-expanded="true"
          aria-label="Buscar tudo"
          autoComplete="off"
          className="h-14 min-w-0 flex-1 bg-transparent font-body text-body-md text-fg placeholder:text-fg-muted focus:outline-none"
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onInputKey}
          placeholder="Ir para uma tela, produto, pedido ou cliente"
          ref={inputRef}
          role="combobox"
          spellCheck={false}
          type="text"
          value={query}
        />
        <kbd className="hidden rounded-field border border-line px-2 py-1 font-label text-label-sm text-fg-muted sm:block">Esc</kbd>
      </div>
      <ul className="max-h-[50vh] overflow-y-auto p-2" id={listId} role="listbox">
        {rows.map((row, index) => (
          <li aria-selected={index === current} id={`${listId}-${index}`} key={row.key} role="option">
            <button
              className={`flex min-h-11 w-full items-center gap-3 rounded-field px-3 py-2 text-left transition-colors ${
                index === current ? "bg-nav-active-bg text-nav-active-fg" : "text-fg hover:bg-raised"
              }`}
              data-testid="panel-search-result"
              onClick={() => go(row)}
              onMouseMove={() => setActive(index)}
              tabIndex={-1}
              type="button"
            >
              <Icon name={row.icon} size={18} />
              <span className="flex-1 truncate font-label text-label-md">{row.title}</span>
              <span className="truncate font-body text-body-sm text-fg-muted">{row.detail}</span>
            </button>
          </li>
        ))}
      </ul>
      <p aria-live="polite" className="border-t border-line px-4 py-2 font-body text-body-sm text-fg-muted" role="status">
        {failed
          ? "Não deu para buscar produtos, pedidos e clientes agora. As telas continuam disponíveis."
          : searching
            ? "Buscando…"
            : rows.length === 0
              ? "Nada encontrado."
              : `${rows.length} resultado(s). Use as setas e Enter.`}
      </p>
    </dialog>
  );
}
