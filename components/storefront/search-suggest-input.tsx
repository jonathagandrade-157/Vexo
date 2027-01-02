"use client";

import Image from "next/image";
import { useEffect, useId, useRef, useState } from "react";

import { formatPrice } from "@/features/products/format-price";

interface Suggestion {
  name: string;
  href: string;
  price: number;
  image: string | null;
  category: string | null;
}

const MIN_LENGTH = 2;

/**
 * JON-266 C (Tecnologia) — o campo de busca do cabeçalho com sugestões de produto. Melhora o campo que já existe: sem
 * JavaScript (ou sem sugestões) o formulário continua enviando `?q=` para a loja. Padrão "combobox com lista" do WAI-ARIA:
 * setas escolhem, Enter abre o produto escolhido (ou busca o termo), Esc fecha.
 */
export function SearchSuggestInput({
  storeSlug,
  defaultValue,
  className,
  placeholder = "Buscar produtos…",
}: {
  storeSlug: string;
  defaultValue?: string;
  className: string;
  placeholder?: string;
}) {
  const listId = useId();
  const [value, setValue] = useState(defaultValue ?? "");
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const term = value.trim();
    if (term.length < MIN_LENGTH) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/loja/${storeSlug}/sugestoes?q=${encodeURIComponent(term)}`, { signal: controller.signal });
        if (!response.ok) return;
        const body = (await response.json()) as { suggestions: Suggestion[] };
        setItems(body.suggestions);
        setActive(-1);
      } catch {
        // Sem rede ou pedido cancelado: a busca normal (Enter) continua valendo.
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [value, storeSlug]);

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, []);

  const showList = open && value.trim().length >= MIN_LENGTH && items.length > 0;

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!showList) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => (current + 1) % items.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => (current <= 0 ? items.length - 1 : current - 1));
    } else if (event.key === "Enter" && active >= 0) {
      event.preventDefault();
      window.location.assign(items[active]!.href);
    }
  }

  return (
    <div className="relative" ref={box}>
      <input
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        aria-autocomplete="list"
        aria-controls={showList ? listId : undefined}
        aria-expanded={showList}
        aria-label="Buscar produtos"
        autoComplete="off"
        className={className}
        name="q"
        onChange={(event) => {
          setValue(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        role="combobox"
        type="search"
        value={value}
      />
      {showList ? (
        <ul
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-96 overflow-y-auto rounded-lg border border-neutral-300 bg-white py-1 text-left shadow-lg"
          data-testid="search-suggestions"
          id={listId}
          role="listbox"
        >
          {items.map((item, index) => (
            <li aria-selected={index === active} id={`${listId}-${index}`} key={item.href} role="option">
              <a
                className={`flex min-h-11 items-center gap-3 px-3 py-2 text-neutral-900 ${index === active ? "bg-neutral-100" : "hover:bg-neutral-50"}`}
                href={item.href}
              >
                <span className="relative h-10 w-10 shrink-0 overflow-hidden rounded bg-neutral-100">
                  {item.image ? <Image alt="" aria-hidden className="object-cover" fill sizes="40px" src={item.image} /> : null}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-label text-label-md">{item.name}</span>
                  {item.category ? <span className="truncate font-body text-body-sm text-neutral-600">{item.category}</span> : null}
                </span>
                <span className="shrink-0 font-label text-label-md">{formatPrice(item.price)}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
