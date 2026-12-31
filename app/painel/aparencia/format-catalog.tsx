"use client";

import { useState } from "react";

import { STOREFRONT_TEMPLATE_LABELS, type StorefrontTemplate } from "@/features/settings/appearance-schema";
import { STORE_FORMAT_SEGMENTS, storeFormatsBySegment, type StoreFormat, type StoreFormatSegment } from "@/features/settings/store-formats";

/** "Only Seller Editorial" → "Editorial": no card cabe numa linha; a confirmação usa o nome completo. */
function templateName(template: StorefrontTemplate) {
  return STOREFRONT_TEMPLATE_LABELS[template].replace(/^Only Seller /, "");
}

/**
 * JON-222 ordem visual 3 (item 6) — formatos prontos: combinações dos 5
 * modelos com cores por segmento. "Ver na prévia" só preenche modelo e cores
 * no editor (a prévia ao lado é a loja real); nada é salvo até "Aplicar
 * formato", que usa a mesma ação de Aparência. "Desfazer" volta ao que
 * estava antes da prévia.
 */
export function FormatCatalog({
  canEdit,
  pending,
  saving,
  onPreview,
  onConfirm,
  onCancel,
}: {
  canEdit: boolean;
  pending: StoreFormat | null;
  saving: boolean;
  onPreview: (format: StoreFormat) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [segment, setSegment] = useState<StoreFormatSegment | null>(null);
  const formats = storeFormatsBySegment(segment);
  const chip = (active: boolean) =>
    active
      ? "inline-flex min-h-11 items-center rounded-full border-2 border-primary bg-primary/10 px-4 font-label text-label-sm text-on-surface"
      : "inline-flex min-h-11 items-center rounded-full border border-surface-container-highest px-4 font-label text-label-sm text-on-surface-variant transition-colors hover:border-primary/40";

  return (
    // Container query: a coluna do editor é estreita mesmo em telas largas, então a grade segue a largura dela, não a da tela.
    <div className="@container flex flex-col gap-4" data-testid="format-catalog">
      <div aria-label="Filtrar por segmento" className="flex flex-wrap gap-2" role="group">
        <button aria-pressed={segment === null} className={chip(segment === null)} onClick={() => setSegment(null)} type="button">
          Todos
        </button>
        {STORE_FORMAT_SEGMENTS.map((item) => (
          <button aria-pressed={segment === item} className={chip(segment === item)} key={item} onClick={() => setSegment(item)} type="button">
            {item}
          </button>
        ))}
      </div>

      {pending ? (
        <div className="flex flex-col gap-3 rounded-xl border-2 border-primary bg-primary/5 p-4" data-testid="format-confirm" role="region" aria-label="Confirmar formato">
          <p className="font-body text-body-md text-on-surface">
            <strong>{pending.name}</strong> está na prévia. Aplicar à loja troca o modelo para{" "}
            <strong>{STOREFRONT_TEMPLATE_LABELS[pending.template]}</strong> e as cores primária e secundária. Logo, banners e produtos não mudam.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              className="inline-flex min-h-11 items-center rounded-lg bg-primary-container px-5 font-label text-label-md text-on-primary-container transition-colors hover:bg-primary-container/90 disabled:cursor-not-allowed disabled:opacity-60"
              disabled={saving}
              onClick={onConfirm}
              type="button"
            >
              {saving ? "Aplicando…" : "Aplicar formato"}
            </button>
            <button
              className="inline-flex min-h-11 items-center rounded-lg border border-surface-container-highest px-5 font-label text-label-md text-on-surface"
              disabled={saving}
              onClick={onCancel}
              type="button"
            >
              Desfazer
            </button>
          </div>
        </div>
      ) : null}

      <ul className="grid grid-cols-1 gap-3 @xl:grid-cols-2" data-testid="format-list">
        {formats.map((format) => {
          const active = pending?.id === format.id;
          return (
            <li
              className={
                active
                  ? "flex flex-col gap-3 rounded-xl border-2 border-primary p-4"
                  : "flex flex-col gap-3 rounded-xl border border-surface-container-highest p-4"
              }
              data-format-id={format.id}
              key={format.id}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-headline text-body-lg font-semibold text-on-surface">{format.name}</h3>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    {format.segment} · modelo {templateName(format.template)}
                  </p>
                </div>
                <div aria-hidden="true" className="flex shrink-0 gap-1">
                  <span className="h-7 w-7 rounded-full border border-surface-container-highest" style={{ backgroundColor: format.primaryColor }} />
                  <span className="h-7 w-7 rounded-full border border-surface-container-highest" style={{ backgroundColor: format.secondaryColor }} />
                </div>
              </div>
              <p className="sr-only">
                Cor primária {format.primaryColor}, cor secundária {format.secondaryColor}.
              </p>
              <button
                aria-label={`Ver ${format.name} na prévia`}
                className="inline-flex min-h-11 items-center justify-center rounded-lg border border-surface-container-highest px-4 font-label text-label-sm text-on-surface transition-colors hover:border-primary/40 disabled:cursor-not-allowed disabled:opacity-60"
                disabled={!canEdit || saving}
                onClick={() => onPreview(format)}
                type="button"
              >
                {active ? "Na prévia" : `Ver ${format.name} na prévia`}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
