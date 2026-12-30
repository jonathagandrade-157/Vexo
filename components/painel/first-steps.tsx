import Link from "next/link";

import { LiveRefresh } from "@/components/painel/live-refresh";
import { CopyButton } from "@/components/ui/copy-button";
import type { FirstStep, FirstStepKey, FirstStepsView } from "@/features/painel/first-steps-logic";

const ACTION: Record<FirstStepKey, { href: string; label: string }> = {
  product: { href: "/painel/produtos/novo", label: "Cadastrar produto" },
  stock: { href: "/painel/estoque", label: "Definir o estoque" },
  publish: { href: "/painel/produtos", label: "Ativar um produto" },
  sale: { href: "/painel/pdv", label: "Vender no balcão" },
};

const INK = "inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-inverse-surface px-5 font-label text-label-md font-semibold text-inverse-on-surface sm:w-auto";

/**
 * "O que fazer agora" para a loja que ainda não vendeu (JON-247). Uma fila de
 * quatro passos calculada de dado real; cada passo cumprido some, e só o
 * primeiro que falta tem botão. Quando o último passo é cumprido, a mesma
 * lista vira o recibo da primeira venda (transição curta, sem animação com
 * `prefers-reduced-motion`). A comanda é de papel: borda tracejada, tinta
 * neutra, sem roxo nem degradê.
 */
export function FirstStepsTicket({
  view,
  tenantId,
  storeLink,
}: {
  view: Extract<FirstStepsView, { kind: "queue" | "receipt" }>;
  tenantId: string;
  storeLink: string;
}) {
  const receipt = view.kind === "receipt";
  const pending = receipt ? [] : view.pending;
  const next = pending[0];
  const order = (step: FirstStep) => String(view.steps.findIndex((s) => s.key === step.key) + 1).padStart(2, "0");
  return (
    <div
      className={`flex flex-col gap-4 rounded-sm border-2 border-dashed px-4 py-5 transition-[background-color,border-color] duration-200 motion-reduce:transition-none md:px-6 ${
        receipt ? "border-tone-success bg-tone-success-container/30" : "border-outline bg-surface-container-lowest"
      }`}
      data-mode={view.kind}
      data-testid="first-steps"
    >
      <LiveRefresh showStatus={false} tenantId={tenantId} topics={["sales"]} />
      {receipt ? (
        <>
          <p className="font-label text-label-md font-semibold uppercase tracking-widest text-tone-success">Recibo · primeira venda</p>
          <p className="font-headline text-title-lg font-semibold text-on-surface" data-testid="first-steps-receipt-title">
            Sua primeira venda saiu. A loja está funcionando.
          </p>
          <ol className="flex flex-col divide-y divide-dashed divide-outline-variant">
            {view.steps.map((step) => (
              <li className="flex items-baseline gap-3 py-2 font-body text-body-md text-on-surface" data-step={step.key} key={step.key}>
                <span aria-hidden="true" className="font-label text-label-md font-semibold text-tone-success">
                  ✓
                </span>
                <span className="flex-1">{step.title}</span>
              </li>
            ))}
          </ol>
          <p className="font-body text-body-sm text-on-surface-variant">Este recibo some quando a segunda venda chegar.</p>
        </>
      ) : (
        <>
          <p className="font-label text-label-md font-semibold uppercase tracking-widest text-on-surface-variant" data-testid="first-steps-count">
            Primeiros passos · {view.doneCount} de {view.total}
          </p>
          {next ? (
            <div className="flex flex-col gap-2" data-step={next.key} data-testid="first-steps-next">
              <h3 className="font-headline text-title-lg font-semibold text-on-surface md:text-headline-sm">{next.title}</h3>
              <p className="font-body text-body-md text-on-surface-variant">{next.detail}</p>
              <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
                <Link className={INK} data-testid="first-steps-action" href={ACTION[next.key].href}>
                  {ACTION[next.key].label}
                </Link>
                {next.key === "sale" ? (
                  <CopyButton copiedAnnouncement="Link da loja copiado." data-testid="first-steps-copy" failedNotice="Não deu para copiar. Abra a loja e copie o endereço." label="Copiar link da loja" value={storeLink} variant="secondary" />
                ) : null}
              </div>
            </div>
          ) : null}
          {pending.length > 1 ? (
            <ol className="flex flex-col divide-y divide-dashed divide-outline-variant border-t border-dashed border-outline" data-testid="first-steps-later">
              {pending.slice(1).map((step) => (
                <li className="flex items-baseline gap-3 py-2 font-body text-body-md text-on-surface" data-step={step.key} key={step.key}>
                  <span aria-hidden="true" className="font-label text-label-md font-semibold tabular-nums text-on-surface-variant">
                    {order(step)}
                  </span>
                  <span className="flex-1">{step.title}</span>
                </li>
              ))}
            </ol>
          ) : null}
        </>
      )}
    </div>
  );
}
