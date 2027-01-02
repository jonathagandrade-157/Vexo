"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { memo, useEffect, useMemo, useOptimistic, useRef, useState, useTransition } from "react";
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

import { notifyWithUndo } from "@/components/ui/notify";
import { deleteProductAction, setProductsStatusAction } from "@/features/products/actions";
import { duplicateProductAction } from "@/features/products/duplicate-actions";
import { describeBatchResult, type BatchItemResult, type ChannelCardState } from "@/features/products/catalog-cards-logic";
import type { CatalogCard } from "@/features/products/catalog-cards";
import { variantGapCopy, variantsHref, type VariantGap } from "@/features/products/variant-coverage";
import { formatPrice } from "@/features/products/format-price";
import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { Icon } from "@/components/ui/icon";

const CHIP: Record<ChannelCardState, string> = {
  synced: "bg-success-bg text-success",
  sending: "bg-sky-500/10 text-sky-300",
  divergent: "bg-warning-bg text-warning",
  failed: "bg-critical-bg text-critical",
  blocked: "bg-critical-bg text-critical",
  reconnect: "bg-critical-bg text-critical",
  unknown: "bg-raised text-on-surface-variant",
  not_linked: "bg-raised text-on-surface-variant",
  not_verified: "bg-raised text-on-surface-variant",
  publish_off: "bg-raised text-on-surface-variant",
  no_access: "bg-raised text-on-surface-variant",
};

const FOCUS_RING = "outline-none data-[focus-visible]:ring-2 data-[focus-visible]:ring-primary data-[focus-visible]:ring-offset-2 data-[focus-visible]:ring-offset-surface";

type Verb = "active" | "inactive";
const VERB_TEXT: Record<Verb, string> = { active: "ativados", inactive: "desativados" };

export function CatalogGrid({ cards: serverCards, canEdit, canDelete, canCreate = false }: { cards: CatalogCard[]; canEdit: boolean; canDelete: boolean; canCreate?: boolean }) {
  const router = useRouter();
  // JON-266 D — atualização otimista: o novo status e o aviso com "Desfazer" aparecem no clique (sem esperar o servidor).
  // Se o servidor recusar, o status volta sozinho ao do servidor (o React descarta o otimista ao fim da transição) e o aviso sai.
  const [cards, setOptimisticStatus] = useOptimistic(serverCards, (current, change: { ids: string[]; status: "active" | "inactive" }) =>
    current.map((card) => (change.ids.includes(card.id) ? { ...card, status: change.status } : card)),
  );
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selection>(new Set());
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ text: string; failedIds: string[]; verb: Verb; ok: boolean } | null>(null);
  const inFlight = useRef(false);
  const duplicating = useRef(false);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);

  /** JON-272 parte B — duplica como rascunho e abre a cópia; um envio por vez (toque duplo não cria duas cópias). */
  function duplicate(id: string) {
    if (duplicating.current) return;
    duplicating.current = true;
    setDuplicateError(null);
    startTransition(async () => {
      try {
        const response = await duplicateProductAction(id);
        if (response.status === "error") {
          setDuplicateError(response.message);
          return;
        }
        router.push(`/painel/produtos/${response.productId}/editar?copia=${id}`);
      } catch {
        setDuplicateError("Sem resposta do servidor. Confira a lista antes de tentar de novo; repetir pode criar outra cópia.");
      } finally {
        duplicating.current = false;
      }
    });
  }

  const allIds = useMemo(() => cards.map((c) => c.id), [cards]);
  // Nomes vistos nesta tela, mantidos mesmo depois que um produto sai da lista (falha parcial e nova tentativa).
  const seenNames = useRef(new Map<string, string>());
  useEffect(() => {
    for (const c of cards) seenNames.current.set(c.id, c.name);
  }, [cards]);
  const selectedIds = selected === "all" ? allIds : allIds.filter((id) => selected.has(id));

  function run(ids: string[], verb: Verb, undoing = false) {
    if (inFlight.current || ids.length === 0) return; // um envio por vez: clique duplo não dispara outro lote
    inFlight.current = true;
    setResult(null);
    // O "Desfazer" já aparece no clique; um toque nele pode chegar antes de o servidor assentar, então ele espera este envio acabar.
    let markSettled: () => void = () => {};
    const thisRunSettled = new Promise<void>((resolve) => {
      markSettled = resolve;
    });
    startTransition(async () => {
      let undoNotice: Promise<() => void> | null = null;
      const dismissUndo = () => void undoNotice?.then((dismiss) => dismiss());
      try {
        setOptimisticStatus({ ids, status: verb });
        const undoVerb: Verb = verb === "active" ? "inactive" : "active";
        undoNotice = undoing
          ? null
          : notifyWithUndo({ message: ids.length === 1 ? "Status do produto alterado" : `Status de ${ids.length} produtos alterado`, onUndo: async () => {
                await thisRunSettled;
                run(ids, undoVerb, true);
              },
            });
        const response = await setProductsStatusAction(ids, verb);
        if (!response.ok) {
          dismissUndo();
          setResult({ text: response.error, failedIds: ids, verb, ok: false });
          return;
        }
        // O servidor não lê o nome de um produto que já sumiu; a tela ainda sabe qual era.
        const results: BatchItemResult[] = response.results.map((r) => ({ ...r, name: seenNames.current.get(r.id) ?? r.name }));
        const failedIds = results.filter((r) => !r.ok).map((r) => r.id);
        setResult({ text: describeBatchResult(results, VERB_TEXT[verb]), failedIds, verb, ok: failedIds.length === 0 });
        // JON-266: lote inteiro certo mantém o "Desfazer" (já na tela desde o clique); se algum falhou, o aviso sai e fica o resultado.
        if (failedIds.length > 0) dismissUndo();
        // Só o que falhou continua selecionado, pronto para tentar de novo.
        setSelected(new Set(failedIds));
        router.refresh();
      } catch {
        dismissUndo();
        setResult({ text: "Não recebemos a resposta. Confira a lista e tente de novo; repetir não duplica nada.", failedIds: ids, verb, ok: false });
      } finally {
        inFlight.current = false;
        markSettled();
      }
    });
  }

  // Ações estáveis (sempre a versão mais recente por ref) para o corpo memoizado do cartão não redesenhar à toa.
  const latest = useRef({ duplicate, run });
  useEffect(() => {
    latest.current = { duplicate, run };
  });
  const actions = useMemo<CardActions>(
    () => ({
      duplicate: (id) => latest.current.duplicate(id),
      toggle: (id, status) => latest.current.run([id], status === "active" ? "inactive" : "active"),
      askDelete: (id, name) => setDeleteTarget({ id, name }),
    }),
    [],
  );

  return (
    <RouterProvider navigate={(href) => router.push(href)}>
      <div className="flex flex-col gap-4">
        {canEdit ? (
          <div
            aria-label="Ações em lote"
            className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-panel border border-line surface-glass-raised p-3 backdrop-blur"
            data-testid="catalog-batch-bar"
            role="toolbar"
          >
            <span className="font-label text-label-md text-on-surface" data-testid="catalog-selected-count">
              {selectedIds.length === 0 ? "Marque os produtos para agir em lote" : `${selectedIds.length} selecionado${selectedIds.length === 1 ? "" : "s"}`}
            </span>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button
                className={`os-press rounded-button bg-accent px-3 py-2 font-label text-label-md text-on-accent disabled:opacity-50 ${FOCUS_RING}`}
                data-testid="catalog-batch-activate"
                isDisabled={pending || selectedIds.length === 0}
                onPress={() => run(selectedIds, "active")}
              >
                Ativar
              </Button>
              <Button
                className={`rounded-lg border border-line px-3 py-2 font-label text-label-md text-on-surface disabled:opacity-50 ${FOCUS_RING}`}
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
                  <p className={`font-body text-body-sm ${result.ok ? "text-success" : "text-warning"}`} data-testid="catalog-batch-result">
                    {result.text}
                  </p>
                  {result.failedIds.length > 0 ? (
                    <Button
                      className={`rounded-lg border border-warning/40 px-3 py-1 font-label text-label-sm text-warning ${FOCUS_RING}`}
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

        <p aria-live="polite" className="font-body text-body-sm text-success empty:hidden" data-testid="catalog-notice" role="status">
          {notice}
        </p>
        {duplicateError ? (
          <p className="font-body text-body-sm text-critical" data-testid="catalog-duplicate-error" role="alert">
            {duplicateError}
          </p>
        ) : null}

        <GridList
          aria-label="Produtos do catálogo"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-1 min-[900px]:grid-cols-2 xl:grid-cols-3"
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
                `relative flex cursor-pointer flex-col gap-3 rounded-panel border bg-panel p-3 outline-none transition-colors ${
                  isSelected ? "border-fg-muted bg-raised" : "border-surface-container-highest hover:bg-surface-container/50"
                } ${isFocusVisible ? "ring-2 ring-primary ring-offset-2 ring-offset-surface" : ""}`
              }
              data-product-id={card.id}
              data-testid="catalog-card"
              id={card.id}
              textValue={card.name}
            >
              {({ selectionMode }) => (
                <CatalogCardBody
                  actions={actions}
                  canCreate={canCreate}
                  canDelete={canDelete}
                  canEdit={canEdit}
                  card={card}
                  multiple={selectionMode === "multiple"}
                  pending={pending}
                />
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

interface CardActions {
  duplicate: (id: string) => void;
  toggle: (id: string, status: "active" | "inactive") => void;
  askDelete: (id: string, name: string) => void;
}

/**
 * Corpo do cartão memoizado: marcar um produto muda a seleção de todo o grid, mas só o cartão marcado precisa redesenhar
 * (foto, menu, canais e estoque dos outros ficam como estão). Mede-se no INP do clique de seleção com a CPU 4× mais lenta.
 */
const CatalogCardBody = memo(function CatalogCardBody({
  card,
  canEdit,
  canDelete,
  canCreate,
  multiple,
  pending,
  actions,
}: {
  card: CatalogCard;
  canEdit: boolean;
  canDelete: boolean;
  canCreate: boolean;
  multiple: boolean;
  pending: boolean;
  actions: CardActions;
}) {
  return (
    <>
        <div className="flex items-start gap-3">
          {multiple ? (
            <Checkbox
              aria-label={`Selecionar ${card.name}`}
              className={`group mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg ${FOCUS_RING}`}
              data-testid="catalog-card-select"
              slot="selection"
            >
              {({ isSelected }) => (
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded border ${
                    isSelected ? "border-accent bg-accent text-on-accent" : "border-fg-muted bg-transparent"
                  }`}
                >
                  {isSelected ? <Icon name="check" size={14} /> : null}
                </span>
              )}
            </Checkbox>
          ) : null}
          <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-field border border-line bg-app">
            {card.mainImage ? (
              <Image alt="" className="h-full w-full object-cover" height={64} src={getProductImagePublicUrl(card.mainImage)} width={64} />
            ) : (
              <Icon name="image" size={20} className="text-fg-muted" label="Sem foto" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="line-clamp-2 font-label text-label-md text-on-surface" data-testid="catalog-card-name">
              {card.name}
            </h3>
            <p className="font-body text-body-sm text-on-surface-variant" data-testid="catalog-card-sku">
              {card.skuLabel ?? "Sem SKU"}
            </p>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-body text-body-sm text-on-surface">
              {card.promotionalPrice !== null ? formatPrice(card.promotionalPrice) : formatPrice(card.price)}
              <span
                className={`rounded-full px-2 py-0.5 font-label text-label-sm ${
                  card.status === "active" ? "bg-success-bg text-success" : "bg-neutral-bg text-neutral"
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
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-on-surface-variant hover:bg-raised ${FOCUS_RING}`}
              data-testid="catalog-card-menu"
            >
              <Icon name="more_vert" size={20} />
            </Button>
            <Popover className="min-w-52 rounded-panel border border-line bg-raised p-1 shadow-lg" placement="bottom end">
              <Menu aria-label={`Ações de ${card.name}`} className="outline-none" data-testid="catalog-card-menu-list">
                <MenuItem className="cursor-pointer rounded-lg px-3 py-2 font-body text-body-md text-on-surface outline-none data-[focused]:bg-raised" href={`/painel/produtos/${card.id}/editar`}>
                  Editar produto
                </MenuItem>
                {card.inventoryHref ? (
                  <MenuItem className="cursor-pointer rounded-lg px-3 py-2 font-body text-body-md text-on-surface outline-none data-[focused]:bg-raised" href={card.inventoryHref}>
                    Histórico do estoque
                  </MenuItem>
                ) : null}
                {canCreate ? (
                  <MenuItem
                    className="cursor-pointer rounded-lg px-3 py-2 font-body text-body-md text-on-surface outline-none data-[focused]:bg-raised data-[disabled]:opacity-50"
                    data-testid="catalog-card-duplicate"
                    isDisabled={pending}
                    onAction={() => actions.duplicate(card.id)}
                  >
                    Duplicar produto
                  </MenuItem>
                ) : null}
                {canEdit ? (
                  <MenuItem
                    className="cursor-pointer rounded-lg px-3 py-2 font-body text-body-md text-on-surface outline-none data-[focused]:bg-raised data-[disabled]:opacity-50"
                    isDisabled={pending}
                    onAction={() => actions.toggle(card.id, card.status)}
                  >
                    {card.status === "active" ? "Desativar" : "Ativar"}
                  </MenuItem>
                ) : null}
                {canDelete ? (
                  <MenuItem
                    className="cursor-pointer rounded-lg px-3 py-2 font-body text-body-md text-critical outline-none data-[focused]:bg-critical-bg"
                    data-testid="catalog-card-delete"
                    onAction={() => actions.askDelete(card.id, card.name)}
                  >
                    Excluir produto
                  </MenuItem>
                ) : null}
              </Menu>
            </Popover>
          </MenuTrigger>
        </div>

        <dl className="grid grid-cols-2 gap-2 rounded-lg bg-raised/60 p-2">
          <div>
            <dt className="font-label text-label-sm text-on-surface-variant">Disponível</dt>
            <dd
              className={`font-label text-label-lg ${card.available === 0 ? "text-critical" : card.lowStock ? "text-warning" : "text-on-surface"}`}
              data-testid="catalog-card-available"
            >
              {card.available === null ? "Sem controle" : card.available === 0 ? "0 · sem estoque" : card.available}
            </dd>
          </div>
          <div>
            <dt className="font-label text-label-sm text-on-surface-variant">Reservado</dt>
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
            className={`mt-auto flex min-h-11 items-center justify-center gap-2 rounded-lg bg-warning-bg px-3 py-2 font-label text-label-md text-warning hover:bg-warning-bg ${FOCUS_RING}`}
            data-testid="catalog-card-primary"
            href={card.primary.href}
          >
            <Icon name="priority_high" size={18} />
            {card.primary.label}
          </Link>
        ) : (
          <Link
            className={`mt-auto flex min-h-11 items-center justify-center rounded-lg border border-line px-3 py-2 font-label text-label-md text-on-surface hover:bg-raised ${FOCUS_RING}`}
            data-testid="catalog-card-primary"
            href={`/painel/produtos/${card.id}/editar`}
          >
            Abrir
          </Link>
        )}
    </>
  );
});

/** JON-222 rev4 — opções sem variante ativa: na loja aparece como Esgotado. Texto + ícone + link, não só cor. */
function VariantGapNotice({ gap, count, productId }: { gap: VariantGap; count: number; productId: string }) {
  const copy = variantGapCopy(gap, count);
  return (
    <div
      className="flex flex-col gap-1 rounded-lg border border-critical/40 bg-critical-bg p-2 text-critical"
      data-gap={gap}
      data-testid="catalog-card-variant-gap"
    >
      <p className="flex items-center gap-1 font-label text-label-md">
        <Icon name="warning" size={18} />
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
      className="w-full max-w-[420px] rounded-panel border border-line bg-raised p-0 text-on-surface backdrop:bg-black/60"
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
          <p className="rounded-lg border border-critical/40 bg-critical-bg px-3 py-2 font-body text-body-sm text-critical" role="alert">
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
            className="min-h-11 os-press rounded-button border border-critical/40 bg-critical-bg px-4 py-2 font-label text-label-md text-critical hover:border-critical disabled:cursor-not-allowed disabled:opacity-60"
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
