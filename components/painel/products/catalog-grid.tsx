"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  Button,
  Checkbox,
  GridList,
  GridListItem,
  Link,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  RouterProvider,
  type Selection,
} from "react-aria-components";

import { deleteProductAction, setProductsStatusAction } from "@/features/products/actions";
import { describeBatchResult, type BatchItemResult, type ChannelCardState } from "@/features/products/catalog-cards-logic";
import type { CatalogCard } from "@/features/products/catalog-cards";
import { variantGapCopy, variantsHref, type VariantGap } from "@/features/products/variant-coverage";
import { formatPrice } from "@/features/products/format-price";
import { getProductImagePublicUrl } from "@/features/products/image-storage";

const CHIP: Record<ChannelCardState, string> = {
  synced: "bg-emerald-500/10 text-emerald-400",
  sending: "bg-sky-500/10 text-sky-300",
  divergent: "bg-amber-500/10 text-amber-300",
  failed: "bg-error-container/20 text-error",
  blocked: "bg-error-container/20 text-error",
  reconnect: "bg-error-container/20 text-error",
  unknown: "bg-surface-container-highest text-on-surface-variant",
  not_linked: "bg-surface-container-highest text-on-surface-variant",
  not_verified: "bg-surface-container-highest text-on-surface-variant",
  publish_off: "bg-surface-container-highest text-on-surface-variant",
  no_access: "bg-surface-container-highest text-on-surface-variant",
};

const FOCUS_RING = "outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-primary data-[focus-visible]:ring-offset-2 data-[focus-visible]:ring-offset-surface";

type Verb = "active" | "inactive";
const VERB_TEXT: Record<Verb, string> = { active: "ativados", inactive: "desativados" };

export function CatalogGrid({ cards, canEdit, canDelete }: { cards: CatalogCard[]; canEdit: boolean; canDelete: boolean }) {
  const router = useRouter();
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selection>(new Set());
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ text: string; failedIds: string[]; verb: Verb; ok: boolean } | null>(null);
  const inFlight = useRef(false);

  const allIds = useMemo(() => cards.map((c) => c.id), [cards]);
  // Nomes vistos nesta tela, mantidos mesmo depois que um produto sai da lista (falha parcial e nova tentativa).
  const seenNames = useRef(new Map<string, string>());
  useEffect(() => {
    for (const c of cards) seenNames.current.set(c.id, c.name);
  }, [cards]);
  const selectedIds = selected === "all" ? allIds : allIds.filter((id) => selected.has(id));

  function run(ids: string[], verb: Verb) {
    if (inFlight.current || ids.length === 0) return; // um envio por vez: clique duplo não dispara outro lote
    inFlight.current = true;
    setResult(null);
    startTransition(async () => {
      try {
        const response = await setProductsStatusAction(ids, verb);
        if (!response.ok) {
          setResult({ text: response.error, failedIds: ids, verb, ok: false });
          return;
        }
        // O servidor não lê o nome de um produto que já sumiu; a tela ainda sabe qual era.
        const results: BatchItemResult[] = response.results.map((r) => ({ ...r, name: seenNames.current.get(r.id) ?? r.name }));
        const failedIds = results.filter((r) => !r.ok).map((r) => r.id);
        setResult({ text: describeBatchResult(results, VERB_TEXT[verb]), failedIds, verb, ok: failedIds.length === 0 });
        // Só o que falhou continua selecionado, pronto para tentar de novo.
        setSelected(new Set(failedIds));
        router.refresh();
      } catch {
        setResult({ text: "Não recebemos a resposta. Confira a lista e tente de novo; repetir não duplica nada.", failedIds: ids, verb, ok: false });
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <RouterProvider navigate={(href) => router.push(href)}>
      <div className="flex flex-col gap-4">
        {canEdit ? (
          <div
            aria-label="Ações em lote"
            className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-surface-container-highest bg-surface-container-low/95 p-3 backdrop-blur"
            data-testid="catalog-batch-bar"
            role="toolbar"
          >
            <span className="font-label text-label-md text-on-surface" data-testid="catalog-selected-count">
              {selectedIds.length === 0 ? "Marque os produtos para agir em lote" : `${selectedIds.length} selecionado${selectedIds.length === 1 ? "" : "s"}`}
            </span>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button
                className={`rounded-lg bg-primary-container px-3 py-2 font-label text-label-md text-on-primary-container disabled:opacity-50 ${FOCUS_RING}`}
                data-testid="catalog-batch-activate"
                isDisabled={pending || selectedIds.length === 0}
                onPress={() => run(selectedIds, "active")}
              >
                Ativar
              </Button>
              <Button
                className={`rounded-lg border border-surface-container-highest px-3 py-2 font-label text-label-md text-on-surface disabled:opacity-50 ${FOCUS_RING}`}
                data-testid="catalog-batch-deactivate"
                isDisabled={pending || selectedIds.length === 0}
                onPress={() => run(selectedIds, "inactive")}
              >
                Desativar
              </Button>
              <Button
                className={`rounded-lg px-3 py-2 font-label text-label-md text-on-surface-variant disabled:opacity-50 ${FOCUS_RING}`}
                isDisabled={pending || selectedIds.length === 0}
                onPress={() => setSelected(new Set())}
              >
                Limpar seleção
              </Button>
            </div>
            <div aria-live="polite" className="w-full" role="status">
              {pending ? (
                <p className="font-body text-body-sm text-on-surface-variant" data-testid="catalog-batch-pending">
                  Atualizando…
                </p>
              ) : result ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p className={`font-body text-body-sm ${result.ok ? "text-emerald-400" : "text-amber-300"}`} data-testid="catalog-batch-result">
                    {result.text}
                  </p>
                  {result.failedIds.length > 0 ? (
                    <Button
                      className={`rounded-lg border border-amber-300/40 px-3 py-1 font-label text-label-sm text-amber-300 ${FOCUS_RING}`}
                      data-testid="catalog-batch-retry"
                      onPress={() => run(result.failedIds, result.verb)}
                    >
                      Tentar de novo
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <p aria-live="polite" className="font-body text-body-sm text-emerald-400 empty:hidden" data-testid="catalog-notice" role="status">
          {notice}
        </p>

        <GridList
          aria-label="Produtos do catálogo"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3"
          data-testid="catalog-grid"
          items={cards}
          keyboardNavigationBehavior="tab"
          layout="grid"
          onAction={(key) => router.push(`/painel/produtos/${String(key)}/editar`)}
          onSelectionChange={setSelected}
          selectedKeys={selected}
          selectionBehavior="toggle"
          selectionMode={canEdit ? "multiple" : "none"}
        >
          {(card) => (
            <GridListItem
              className={({ isSelected, isFocusVisible }) =>
                `relative flex cursor-pointer flex-col gap-3 rounded-xl border bg-surface-container-lowest p-3 outline-none transition-colors ${
                  isSelected ? "border-primary bg-primary/5" : "border-surface-container-highest hover:bg-surface-container/50"
                } ${isFocusVisible ? "ring-2 ring-primary ring-offset-2 ring-offset-surface" : ""}`
              }
              data-product-id={card.id}
              data-testid="catalog-card"
              id={card.id}
              textValue={card.name}
            >
              {({ selectionMode }) => (
                <>
                  <div className="flex items-start gap-3">
                    {selectionMode === "multiple" ? (
                      <Checkbox
                        aria-label={`Selecionar ${card.name}`}
                        className={`group mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg ${FOCUS_RING}`}
                        data-testid="catalog-card-select"
                        slot="selection"
                      >
                        {({ isSelected }) => (
                          <span
                            className={`flex h-5 w-5 items-center justify-center rounded border ${
                              isSelected ? "border-primary bg-primary text-on-primary" : "border-outline bg-transparent"
                            }`}
                          >
                            {isSelected ? <span className="material-symbols-outlined text-[16px]">check</span> : null}
                          </span>
                        )}
                      </Checkbox>
                    ) : null}
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-container-highest">
                      {card.mainImage ? (
                        <Image alt="" className="h-full w-full object-cover" height={64} src={getProductImagePublicUrl(card.mainImage)} width={64} />
                      ) : (
                        <span aria-label="Sem foto" className="material-symbols-outlined text-outline" role="img">
                          image
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="line-clamp-2 font-label text-label-md text-on-surface" data-testid="catalog-card-name">
                        {card.name}
                      </h3>
                      <p className="font-body text-body-sm text-on-surface-variant" data-testid="catalog-card-sku">
                        {card.skuLabel ?? "Sem SKU"}
                      </p>
                      <p className="font-body text-body-sm text-on-surface">
                        {card.promotionalPrice !== null ? formatPrice(card.promotionalPrice) : formatPrice(card.price)}
                        <span
                          className={`ml-2 rounded px-1.5 py-0.5 font-label text-label-sm uppercase ${
                            card.status === "active" ? "bg-emerald-500/10 text-emerald-400" : "bg-surface-container-highest text-on-surface-variant"
                          }`}
                          data-testid="catalog-card-status"
                        >
                          {card.status === "active" ? "Ativo" : "Inativo"}
                        </span>
                      </p>
                    </div>
                    <MenuTrigger>
                      <Button
                        aria-label={`Mais ações para ${card.name}`}
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container-highest ${FOCUS_RING}`}
                        data-testid="catalog-card-menu"
                      >
                        <span className="material-symbols-outlined text-[20px]">more_vert</span>
                      </Button>
                      <Popover className="min-w-52 rounded-xl border border-surface-container-highest bg-surface-container-low p-1 shadow-lg" placement="bottom end">
                        <Menu aria-label={`Ações de ${card.name}`} className="outline-none" data-testid="catalog-card-menu-list">
                          <MenuItem className="cursor-pointer rounded-lg px-3 py-2 font-body text-body-md text-on-surface outline-none data-[focused]:bg-surface-container-highest" href={`/painel/produtos/${card.id}/editar`}>
                            Editar produto
                          </MenuItem>
                          {card.inventoryHref ? (
                            <MenuItem className="cursor-pointer rounded-lg px-3 py-2 font-body text-body-md text-on-surface outline-none data-[focused]:bg-surface-container-highest" href={card.inventoryHref}>
                              Histórico do estoque
                            </MenuItem>
                          ) : null}
                          {canEdit ? (
                            <MenuItem
                              className="cursor-pointer rounded-lg px-3 py-2 font-body text-body-md text-on-surface outline-none data-[focused]:bg-surface-container-highest data-[disabled]:opacity-50"
                              isDisabled={pending}
                              onAction={() => run([card.id], card.status === "active" ? "inactive" : "active")}
                            >
                              {card.status === "active" ? "Desativar" : "Ativar"}
                            </MenuItem>
                          ) : null}
                          {canDelete ? (
                            <MenuItem
                              className="cursor-pointer rounded-lg px-3 py-2 font-body text-body-md text-error outline-none data-[focused]:bg-error-container/20"
                              data-testid="catalog-card-delete"
                              onAction={() => setDeleteTarget({ id: card.id, name: card.name })}
                            >
                              Excluir produto
                            </MenuItem>
                          ) : null}
                        </Menu>
                      </Popover>
                    </MenuTrigger>
                  </div>

                  <dl className="grid grid-cols-2 gap-2 rounded-lg bg-surface-container-low/60 p-2">
                    <div>
                      <dt className="font-label text-label-sm uppercase text-on-surface-variant">Disponível</dt>
                      <dd
                        className={`font-label text-label-lg ${card.available === 0 ? "text-error" : card.lowStock ? "text-amber-300" : "text-on-surface"}`}
                        data-testid="catalog-card-available"
                      >
                        {card.available === null ? "Sem controle" : card.available === 0 ? "0 · sem estoque" : card.available}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-label text-label-sm uppercase text-on-surface-variant">Reservado</dt>
                      <dd className="font-label text-label-lg text-on-surface" data-testid="catalog-card-reserved" title={card.reserved === null && card.available !== null ? "Sem acesso ao estoque" : undefined}>
                        {card.reserved === null ? "—" : card.reserved}
                      </dd>
                    </div>
                  </dl>

                  {card.variantGap ? <VariantGapNotice count={card.variantCount} gap={card.variantGap} productId={card.id} /> : null}

                  {card.channels.length > 0 ? (
                    <ul aria-label="Canais de venda" className="flex flex-col gap-1" data-testid="catalog-card-channels">
                      {card.channels.map((ch) => (
                        <li className="flex flex-wrap items-center gap-2" data-channel={ch.channel} data-state={ch.state} key={ch.connectionId}>
                          <span className="w-28 shrink-0 font-body text-body-sm text-on-surface-variant">{ch.channelLabel}</span>
                          <span className={`rounded-full px-2 py-0.5 font-label text-label-sm ${CHIP[ch.state]}`}>{ch.label}</span>
                          {ch.detail ? <span className="w-full font-body text-body-sm text-on-surface-variant">{ch.detail}</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="font-body text-body-sm text-on-surface-variant">Nenhum canal de venda conectado.</p>
                  )}

                  {card.primary.kind === "review" ? (
                    <Link
                      className={`mt-auto flex min-h-11 items-center justify-center gap-2 rounded-lg bg-amber-500/15 px-3 py-2 font-label text-label-md text-amber-200 hover:bg-amber-500/25 ${FOCUS_RING}`}
                      data-testid="catalog-card-primary"
                      href={card.primary.href}
                    >
                      <span aria-hidden className="material-symbols-outlined text-[18px]">
                        priority_high
                      </span>
                      {card.primary.label}
                    </Link>
                  ) : (
                    <Link
                      className={`mt-auto flex min-h-11 items-center justify-center rounded-lg border border-surface-container-highest px-3 py-2 font-label text-label-md text-on-surface hover:bg-surface-container-highest ${FOCUS_RING}`}
                      data-testid="catalog-card-primary"
                      href={`/painel/produtos/${card.id}/editar`}
                    >
                      Abrir
                    </Link>
                  )}
                </>
              )}
            </GridListItem>
          )}
        </GridList>
        <DeleteProductDialog
          onClose={() => setDeleteTarget(null)}
          onDeleted={(name) => {
            setNotice(`"${name}" foi excluído.`);
            if (deleteTarget) setSelected((prev) => (prev === "all" ? new Set(allIds.filter((id) => id !== deleteTarget.id)) : new Set([...prev].filter((id) => id !== deleteTarget.id))));
            router.refresh();
          }}
          target={deleteTarget}
        />
      </div>
    </RouterProvider>
  );
}

/** JON-222 rev4 — opções sem variante ativa: na loja aparece como Esgotado. Texto + ícone + link, não só cor. */
function VariantGapNotice({ gap, count, productId }: { gap: VariantGap; count: number; productId: string }) {
  const copy = variantGapCopy(gap, count);
  return (
    <div
      className="flex flex-col gap-1 rounded-lg border border-error/40 bg-error-container p-2 text-on-error-container"
      data-gap={gap}
      data-testid="catalog-card-variant-gap"
    >
      <p className="flex items-center gap-1 font-label text-label-md">
        <span aria-hidden="true" className="material-symbols-outlined text-[18px]">
          warning
        </span>
        {copy.label}
      </p>
      <p className="font-body text-body-sm">{copy.detail}</p>
      <Link className={`min-h-11 w-fit content-center font-label text-label-md underline ${FOCUS_RING}`} href={variantsHref(productId)}>
        {copy.action}
      </Link>
    </div>
  );
}

/**
 * Confirmação de exclusão aberta pelo menu do card. Um único `<dialog>` para a
 * grade inteira; ao fechar, o foco volta ao botão de menu do card de origem.
 */
function DeleteProductDialog({
  target,
  onClose,
  onDeleted,
}: {
  target: { id: string; name: string } | null;
  onClose: () => void;
  onDeleted: (name: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (target && !dialog.open) {
      setError(null);
      dialog.showModal();
    }
  }, [target]);

  function restoreFocus(productId: string | undefined) {
    if (!productId) return;
    const button = document.querySelector<HTMLElement>(`[data-product-id="${productId}"] [data-testid="catalog-card-menu"]`);
    (button ?? document.querySelector<HTMLElement>('[data-testid="catalog-grid"]'))?.focus();
  }

  function close() {
    const id = target?.id;
    dialogRef.current?.close();
    onClose();
    requestAnimationFrame(() => restoreFocus(id));
  }

  function confirm() {
    if (!target || running.current) return;
    running.current = true;
    setError(null);
    const { id, name } = target;
    startTransition(async () => {
      try {
        const result = await deleteProductAction(id);
        if (result.status === "error") {
          setError(result.message ?? "Não foi possível excluir o produto.");
          return;
        }
        dialogRef.current?.close();
        onClose();
        onDeleted(name);
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="catalog-grid"]')?.focus());
      } catch {
        setError("Sem resposta do servidor. Verifique a conexão.");
      } finally {
        running.current = false;
      }
    });
  }

  return (
    <dialog
      aria-labelledby="catalog-delete-title"
      className="w-full max-w-[420px] rounded-xl border border-surface-container-highest bg-surface-container-low p-0 text-on-surface backdrop:bg-black/60"
      data-testid="catalog-delete-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) close();
      }}
      ref={dialogRef}
    >
      <div className="flex flex-col gap-4 p-6">
        <h2 className="font-headline text-headline-sm text-on-surface" id="catalog-delete-title">
          Excluir produto
        </h2>
        <p className="font-body text-body-sm text-on-surface-variant">
          Tem certeza que deseja excluir &quot;{target?.name}&quot;? Essa ação não pode ser desfeita.
        </p>
        {error ? (
          <p className="rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error" role="alert">
            {error} Você pode tentar de novo.
          </p>
        ) : null}
        <div className="mt-2 flex justify-end gap-3">
          <button
            className="min-h-11 rounded-lg px-4 py-2 font-label text-label-md text-on-surface-variant transition-colors hover:text-on-surface"
            disabled={pending}
            onClick={close}
            type="button"
          >
            Cancelar
          </button>
          <button
            className="min-h-11 rounded-lg bg-error px-4 py-2 font-label text-label-md text-on-error transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            data-testid="catalog-delete-confirm"
            disabled={pending}
            onClick={confirm}
            type="button"
          >
            {pending ? "Excluindo…" : "Excluir"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
