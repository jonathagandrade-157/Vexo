import type { ProductSpec } from "@/features/storefront/templates/model-style";

/** JON-266 C (Tecnologia) — ficha técnica visível na página do produto: opções do produto e linhas "Rótulo: valor" que o lojista já escreve na descrição. Sem linhas, nada aparece. */
export function ProductTechSheet({ rows }: { rows: ProductSpec[] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="ficha-tecnica" className="rounded-xl border border-outline-variant/60 bg-surface-container-low" data-testid="product-tech-sheet">
      <h2 className="px-4 pb-1 pt-4 font-headline text-headline-sm text-on-surface" id="ficha-tecnica">
        Ficha técnica
      </h2>
      <dl className="divide-y divide-outline-variant/30 px-4 pb-2">
        {rows.map((row) => (
          <div className="grid grid-cols-1 gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" key={row.label}>
            <dt className="font-body text-body-sm font-semibold text-on-surface">{row.label}</dt>
            <dd className="min-w-0 break-words font-body text-body-sm text-on-surface-variant">{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
