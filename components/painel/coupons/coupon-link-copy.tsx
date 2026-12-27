"use client";

import { useEffect, useId, useRef, useState } from "react";

import { buildCouponLink, type CouponLinkTarget } from "@/features/coupons/coupon-link";
import { searchCouponLinkTargetsAction } from "@/features/coupons/panel-actions";

export interface CouponLinkOption {
  name: string;
  slug: string;
}

type TargetKind = CouponLinkTarget["kind"];
type SearchKind = Exclude<TargetKind, "home">;

const selectClass = "min-h-11 w-full rounded-lg border border-outline-variant/60 bg-surface px-3 font-body text-body-md text-on-surface";

/**
 * Busca no servidor, 300 ms depois da última tecla. Cada tecla invalida as
 * respostas ainda em voo (contador `latest`): só a resposta da última busca
 * é aplicada, e nada reaparece depois de limpar o campo.
 */
function useTargetSearch(kind: SearchKind, enabled: boolean) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<CouponLinkOption[] | null>(null);
  const [searching, setSearching] = useState(false);
  const latest = useRef(0);

  useEffect(() => {
    const term = query.trim();
    if (!enabled || term === "") return;
    const ticket = latest.current;
    const timer = setTimeout(() => {
      setSearching(true);
      searchCouponLinkTargetsAction(kind, term).then(
        (rows) => {
          if (ticket !== latest.current) return;
          setFound(rows);
          setSearching(false);
        },
        () => {
          if (ticket !== latest.current) return;
          setFound([]);
          setSearching(false);
        },
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [query, enabled, kind]);

  function change(value: string) {
    latest.current += 1;
    setQuery(value);
    if (value.trim() === "") {
      setFound(null);
      setSearching(false);
    }
  }

  return { query, found, searching: searching && query.trim() !== "", change };
}

/**
 * "Copiar link" de um cupom: quem abre o link fica com o cupom guardado e
 * chega ao destino escolhido (início, um produto ou uma categoria). O link
 * aparece num campo de leitura, para copiar à mão se a área de transferência
 * não estiver disponível. As listas de produtos e categorias trazem só os
 * primeiros por nome (`productTotal`/`categoryTotal` dizem quantos há); acima
 * disso, a busca alcança o resto. Sem destino na lista (busca sem resultado),
 * o link não é gerado e "Copiar link" fica desligado. `inactiveReason`: o cupom não dá desconto agora (pausado,
 * encerrado, esgotado ou ainda não começou) e o link avisa antes de copiar.
 */
export function CouponLinkCopy({
  origin,
  storeSlug,
  code,
  products,
  productTotal = products.length,
  categories,
  categoryTotal = categories.length,
  inactiveReason = null,
  customDomain = false,
}: {
  origin: string;
  storeSlug: string;
  code: string;
  products: CouponLinkOption[];
  productTotal?: number;
  categories: CouponLinkOption[];
  categoryTotal?: number;
  inactiveReason?: string | null;
  /** `origin` é o domínio próprio ativo da loja: o caminho sai sem "/loja/<loja>". */
  customDomain?: boolean;
}) {
  const id = useId();
  const [kind, setKind] = useState<TargetKind>("home");
  const [productChoice, setProductChoice] = useState(products[0]?.slug ?? "");
  const [categoryChoice, setCategoryChoice] = useState(categories[0]?.slug ?? "");
  const [copied, setCopied] = useState<"idle" | "ok" | "manual">("idle");
  const productSearch = useTargetSearch("product", productTotal > products.length);
  const categorySearch = useTargetSearch("category", categoryTotal > categories.length);
  const productOptions = productSearch.found ?? products;
  const categoryOptions = categorySearch.found ?? categories;
  // O destino só vale se estiver na lista que aparece: busca sem resultado não deixa o produto anterior valendo.
  const productSlug = productOptions.some((option) => option.slug === productChoice) ? productChoice : (productOptions[0]?.slug ?? "");
  const categorySlug = categoryOptions.some((option) => option.slug === categoryChoice) ? categoryChoice : (categoryOptions[0]?.slug ?? "");

  const target: CouponLinkTarget | null =
    kind === "product" ? (productSlug ? { kind: "product", slug: productSlug } : null) : kind === "category" ? (categorySlug ? { kind: "category", slug: categorySlug } : null) : { kind: "home" };
  const link = target ? buildCouponLink(origin, storeSlug, code, target, { customDomain }) : "";

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied("ok");
    } catch {
      setCopied("manual");
    }
  }


  return (
    <details className="group" data-testid="coupon-link">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 font-label text-label-md text-on-surface [&::-webkit-details-marker]:hidden" data-testid="coupon-link-toggle">
        <span aria-hidden className="material-symbols-outlined text-lg text-on-surface-variant">
          link
        </span>
        Link do cupom
        <span aria-hidden className="material-symbols-outlined ml-auto text-xl text-on-surface-variant transition-transform group-open:rotate-180">
          expand_more
        </span>
      </summary>
      <div className="flex flex-col gap-3 pt-2">
        <p className="font-body text-body-sm text-on-surface-variant">Quem abrir o link fica com o cupom guardado; o desconto entra quando um produto vai para o carrinho.</p>
        {inactiveReason ? (
          <p
            className="rounded-lg border border-outline-variant/50 bg-surface-container px-3 py-2 font-body text-body-sm text-on-surface"
            data-testid="coupon-link-inactive"
            role="status"
          >
            {inactiveReason} Quem abrir o link agora não recebe desconto.
          </p>
        ) : null}
        <div className="flex flex-col gap-1">
          <label className="font-label text-label-md text-on-surface" htmlFor={`${id}-kind`}>
            Levar para
          </label>
          <select
            className={selectClass}
            data-testid="coupon-link-kind"
            id={`${id}-kind`}
            onChange={(event) => {
              setKind(event.target.value as TargetKind);
              setCopied("idle");
            }}
            value={kind}
          >
            <option value="home">Início da loja</option>
            <option disabled={products.length === 0} value="product">
              Um produto
            </option>
            <option disabled={categories.length === 0} value="category">
              Uma categoria
            </option>
          </select>
        </div>
        {kind === "product" ? (
          <TargetPicker
            hint={{ total: productTotal, shown: products.length, noun: ["produto ativo", "produtos ativos"], first: "primeiros" }}
            id={`${id}-product`}
            label="Produto"
            onChoose={(slug) => {
              setProductChoice(slug);
              setCopied("idle");
            }}
            onQuery={(value) => {
              productSearch.change(value);
              setCopied("idle");
            }}
            options={productOptions}
            search={productSearch}
            searchLabel="Buscar produto"
            searchable={productTotal > products.length}
            testId="product"
            value={productSlug}
          />
        ) : null}
        {kind === "category" ? (
          <TargetPicker
            hint={{ total: categoryTotal, shown: categories.length, noun: ["categoria ativa", "categorias ativas"], first: "primeiras" }}
            id={`${id}-category`}
            label="Categoria"
            onChoose={(slug) => {
              setCategoryChoice(slug);
              setCopied("idle");
            }}
            onQuery={(value) => {
              categorySearch.change(value);
              setCopied("idle");
            }}
            options={categoryOptions}
            search={categorySearch}
            searchLabel="Buscar categoria"
            searchable={categoryTotal > categories.length}
            testId="category"
            value={categorySlug}
          />
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor={`${id}-url`}>
            Link do cupom {code}
          </label>
          <input
            className="min-h-11 w-full min-w-0 rounded-lg border border-outline-variant/60 bg-surface-container px-3 font-body text-body-sm text-on-surface"
            data-testid="coupon-link-url"
            id={`${id}-url`}
            onFocus={(event) => event.currentTarget.select()}
            placeholder={kind === "product" ? "Escolha um produto para gerar o link" : "Escolha uma categoria para gerar o link"}
            readOnly
            value={link}
          />
          <button
            className="min-h-11 flex-shrink-0 rounded-lg border border-primary px-4 font-label text-label-md text-primary transition-colors hover:bg-primary hover:text-on-primary disabled:cursor-not-allowed disabled:border-outline-variant disabled:text-on-surface-variant disabled:hover:bg-transparent"
            data-testid="coupon-link-copy"
            disabled={!link}
            onClick={copy}
            type="button"
          >
            Copiar link
          </button>
        </div>
        <p aria-live="polite" className="min-h-5 font-body text-body-sm text-on-surface-variant" data-testid="coupon-link-status">
          {copied === "ok" ? (inactiveReason ? "Link copiado. Ele só dá desconto quando o cupom voltar a valer." : "Link copiado.") : copied === "manual" ? "Não deu para copiar automaticamente. Selecione o link acima e copie." : ""}
        </p>
      </div>
    </details>
  );
}

/** Lista de destino (produto ou categoria), com busca quando a lista inicial não traz todos. */
function TargetPicker({
  id,
  label,
  searchLabel,
  testId,
  searchable,
  search,
  options,
  value,
  hint,
  onQuery,
  onChoose,
}: {
  id: string;
  label: string;
  searchLabel: string;
  testId: SearchKind;
  searchable: boolean;
  search: { query: string; found: CouponLinkOption[] | null; searching: boolean };
  options: CouponLinkOption[];
  value: string;
  hint: { total: number; shown: number; noun: [string, string]; first: string };
  onQuery: (value: string) => void;
  onChoose: (slug: string) => void;
}) {
  const { found, searching } = search;
  return (
    <div className="flex flex-col gap-1">
      {searchable ? (
        <>
          <label className="font-label text-label-md text-on-surface" htmlFor={`${id}-search`}>
            {searchLabel}
          </label>
          <input
            autoComplete="off"
            className={`${selectClass} py-2`}
            data-testid={`coupon-link-${testId}-search`}
            id={`${id}-search`}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="Nome"
            type="search"
            value={search.query}
          />
          <p className="font-body text-body-sm text-on-surface-variant" data-testid={`coupon-link-${testId}-hint`} role="status">
            {searching
              ? "Buscando…"
              : found
                ? found.length === 0
                  ? `Nenhum${testId === "category" ? "a" : ""} ${hint.noun[0]} com esse nome. Sem destino escolhido, o link não é gerado.`
                  : `${found.length === 20 ? "Os 20 primeiros resultados" : `${found.length} ${found.length === 1 ? "resultado" : "resultados"}`} para a busca.`
                : `A lista mostra ${testId === "category" ? "as" : "os"} ${hint.shown} ${hint.first} de ${hint.total} ${hint.noun[1]}, por nome. Busque para achar qualquer ${testId === "category" ? "uma" : "um"}.`}
          </p>
        </>
      ) : null}
      <label className="font-label text-label-md text-on-surface" htmlFor={id}>
        {label}
      </label>
      <select className={selectClass} data-testid={`coupon-link-${testId}`} disabled={options.length === 0} id={id} onChange={(event) => onChoose(event.target.value)} value={value}>
        {options.map((option) => (
          <option key={option.slug} value={option.slug}>
            {option.name}
          </option>
        ))}
      </select>
    </div>
  );
}
