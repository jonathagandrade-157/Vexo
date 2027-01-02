import type { HighlightLine } from "@/features/storefront/templates/model-style";

/** JON-266 C — linhas curtas logo abaixo do preço (pagamento, garantia, medidas). Só o que existe; sem linhas, nada é renderizado. */
export function ProductHighlights({ lines }: { lines: HighlightLine[] }) {
  if (lines.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-xl border border-outline-variant/40 bg-surface-container-low px-4 py-3 font-body text-body-sm" data-testid="product-highlights">
      {lines.map((line) => (
        <div className="contents" data-highlight={line.key} key={line.key}>
          <dt className="font-semibold text-on-surface">{line.label}</dt>
          <dd className="min-w-0 break-words text-on-surface-variant">{line.value}</dd>
        </div>
      ))}
    </dl>
  );
}
