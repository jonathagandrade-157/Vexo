"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { importListingAction, previewListingImportAction, setImportFollowAction, setPublishNewListingsAction } from "@/features/sales-channels/import-actions";
import { describeImportReason, IMPORT_ACTION_LABELS, type ListingImportPreview, type ListingImportResult } from "@/features/sales-channels/import-schema";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

/**
 * "Publicar na minha loja" de um anúncio do canal: lê o anúncio completo,
 * mostra a prévia (o que acontece, preços, saldo inicial) e só grava no
 * clique de confirmação.
 */
export function ListingImport({
  connectionId,
  itemId,
  channelLabel,
  storeSlug,
}: {
  connectionId: string;
  itemId: string;
  channelLabel: string;
  storeSlug: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [preview, setPreview] = useState<ListingImportPreview | null>(null);
  const [result, setResult] = useState<{ data: ListingImportResult; message?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPreview = () =>
    startTransition(async () => {
      setError(null);
      const r = await previewListingImportAction({ connectionId, itemId });
      if (r.ok) setPreview(r.data);
      else setError(r.error);
    });

  const confirm = () =>
    startTransition(async () => {
      setError(null);
      const r = await importListingAction({ connectionId, itemId });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setResult({ data: r.data, message: r.message });
      setPreview(null);
      router.refresh();
    });

  if (result) {
    return (
      <div className="flex flex-wrap items-center gap-3" data-testid="listing-import-result">
        <p className={`font-body text-body-sm ${result.data.action === "review" ? "text-amber-300" : "text-emerald-400"}`} role="status">
          {result.message}
        </p>
        {result.data.storeUrl ? (
          <Link className="font-label text-label-sm text-primary underline-offset-4 hover:underline" href={result.data.storeUrl} target="_blank">
            Ver na minha loja ↗
          </Link>
        ) : null}
      </div>
    );
  }

  if (!preview) {
    return (
      <div className="flex flex-col gap-1">
        <button
          className="w-fit rounded-lg border border-outline-variant/50 px-3 py-1.5 font-label text-label-sm text-on-surface transition-colors hover:border-primary/50 disabled:opacity-50"
          data-testid="listing-import-open"
          disabled={pending}
          onClick={loadPreview}
          type="button"
        >
          {pending ? `Lendo o anúncio no ${channelLabel}…` : "Publicar na minha loja"}
        </button>
        {error ? (
          <p className="font-body text-body-sm text-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  const canConfirm = preview.action === "create" || preview.action === "link";
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-surface-container-highest p-3" data-testid="listing-import-preview">
      <div>
        <p className="font-label text-label-md text-on-surface">{IMPORT_ACTION_LABELS[preview.action]}</p>
        {preview.action === "review" ? <p className="font-body text-body-sm text-amber-300">{describeImportReason(preview.reason)}</p> : null}
        {preview.productName ? <p className="font-body text-body-sm text-on-surface-variant">Produto da loja: {preview.productName}</p> : null}
      </div>
      {preview.action === "create" ? (
        <div className="flex flex-col gap-1 font-body text-body-sm text-on-surface-variant">
          <p>
            <span className="text-on-surface">{preview.title}</span> · origem: {channelLabel}
          </p>
          <p className="line-clamp-3 whitespace-pre-line">{preview.description ?? "Sem descrição no anúncio."}</p>
          <p>
            {preview.images.length > 0 ? `${preview.images.length} imagem(ns) serão copiadas para a sua loja.` : "O anúncio não tem imagens; adicione depois no produto."}
          </p>
        </div>
      ) : null}
      <table className="w-full text-left font-body text-body-sm">
        <thead className="text-on-surface-variant">
          <tr>
            <th className="py-1 font-normal">Variação</th>
            <th className="py-1 font-normal">SKU</th>
            {preview.action === "create" ? <th className="py-1 text-right font-normal">Preço inicial</th> : null}
            {preview.action === "create" ? <th className="py-1 text-right font-normal">Saldo inicial</th> : null}
          </tr>
        </thead>
        <tbody className="text-on-surface">
          {preview.variations.map((v) => (
            <tr key={v.externalVariationId || "-"}>
              <td className="py-1">{v.label ?? "Única"}</td>
              <td className="py-1">{v.sku ?? "—"}</td>
              {preview.action === "create" ? <td className="py-1 text-right">{v.price !== null ? BRL.format(v.price) : "—"}</td> : null}
              {preview.action === "create" ? <td className="py-1 text-right">{Math.max(v.channelStock ?? 0, 0)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
      {preview.action === "create" ? (
        <p className="font-body text-body-sm text-on-surface-variant">
          O saldo inicial vem do {channelLabel} uma única vez; depois disso o estoque da Only Seller é a referência. Preço e descrição podem ser editados no produto.
        </p>
      ) : null}
      {error ? (
        <p className="font-body text-body-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canConfirm ? (
          <button
            className="rounded-lg bg-primary-container px-4 py-2 font-label text-label-sm text-on-primary-container disabled:opacity-50"
            data-testid="listing-import-confirm"
            disabled={pending}
            onClick={confirm}
            type="button"
          >
            {pending ? "Publicando…" : preview.action === "create" ? "Publicar na loja" : "Vincular ao produto"}
          </button>
        ) : null}
        {preview.productSlug && !canConfirm ? (
          <Link
            className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface"
            href={`/loja/${storeSlug}/produto/${preview.productSlug}`}
            target="_blank"
          >
            Ver na minha loja ↗
          </Link>
        ) : null}
        <button
          className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface-variant"
          disabled={pending}
          onClick={() => setPreview(null)}
          type="button"
        >
          {canConfirm ? "Cancelar" : "Fechar"}
        </button>
      </div>
    </div>
  );
}

/** Adesão: anúncios novos deste canal vão para a loja sozinhos. */
export function PublishNewListingsToggle({ connectionId, enabled, channelLabel }: { connectionId: string; enabled: boolean; channelLabel: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2 font-body text-body-sm text-on-surface">
        <input
          checked={enabled}
          data-testid="publish-new-listings"
          disabled={pending}
          onChange={(e) =>
            startTransition(async () => {
              const r = await setPublishNewListingsAction({ connectionId, enabled: e.target.checked });
              setMessage(r.ok ? (r.message ?? null) : r.error);
              router.refresh();
            })
          }
          type="checkbox"
        />
        Publicar na minha loja os anúncios novos criados no {channelLabel}
      </label>
      <p className="font-body text-body-sm text-on-surface-variant">
        Vale só para anúncios lidos depois de ligar. Os que já existem passam pela prévia, um a um. Casos com dúvida (SKU repetido, mesmo nome) ficam para revisão.
      </p>
      {message ? (
        <p className="font-body text-body-sm text-on-surface-variant" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}

/** "Manter na loja mesmo se o anúncio pausar no canal." */
export function ImportFollowToggle({ importId, follow }: { importId: string; follow: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <label className="flex items-center gap-2 font-body text-body-sm text-on-surface-variant">
      <input
        checked={!follow}
        disabled={pending}
        onChange={(e) =>
          startTransition(async () => {
            await setImportFollowAction({ importId, follow: !e.target.checked });
            router.refresh();
          })
        }
        type="checkbox"
      />
      Manter na loja mesmo se o anúncio pausar no canal
    </label>
  );
}
