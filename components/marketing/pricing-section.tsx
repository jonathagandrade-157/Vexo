import Link from "next/link";
import { Check } from "lucide-react";

import type { PublicPlan } from "@/features/commercial/public-plans";
import { formatPrice } from "@/features/products/format-price";

const PUBLIC_PLAN_SUMMARIES: Record<string, string> = {
  basic: "O essencial para publicar sua loja e começar a vender.",
  intermediate: "Mais controle para catálogos e operações em crescimento.",
  pro: "Mais recursos para uma operação completa.",
};

/**
 * Seção "Planos que crescem com você" de `vexo_landing_page_oficial_desktop`
 * — a única seção da landing page com dados reais (Etapa 14 preparou a RLS
 * `anon` exatamente para isto): consulta os mesmos `plans`/`plan_features`
 * que o MASTER cadastra em `/master/planos`, nunca uma lista de preços
 * hardcoded. Planos sem `monthly_price` cadastrado mostram "A definir" (o
 * mesmo tratamento que `PlanFormDialog` já usa) — nunca um preço inventado.
 */
export function PricingSection({ plans }: { plans: PublicPlan[] }) {
  if (plans.length === 0) return null;

  return (
    <section aria-labelledby="planos-titulo" className="bg-brand-ink px-5 py-16 text-brand-ink-fg md:px-10 md:py-24" data-tone="ink" id="planos">
      <div className="mx-auto max-w-6xl">
        <h2 className="max-w-3xl text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl" id="planos-titulo">
          Planos
        </h2>
        <p className="mt-4 max-w-2xl text-lg font-medium text-brand-ink-muted">
          Teste a Only Seller por {plans[0]?.trial_days ?? 30} dias sem pagar. O valor de cada plano aparece aqui antes da assinatura.
        </p>
        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-3">
          {plans.map((plan) => (
            <div
              className={
                plan.is_featured
                  ? "flex flex-col rounded-xl border-2 border-brand-red bg-brand-ink-raised p-6 sm:p-8"
                  : "flex flex-col rounded-xl border border-brand-ink-line bg-brand-ink-raised p-6 sm:p-8"
              }
              data-testid="plan-card"
              key={plan.slug}
            >
              <h3 className="text-2xl font-bold">
                {plan.name}
                {plan.is_featured ? <span className="ml-2 text-sm font-semibold text-brand-ink-muted">(recomendado)</span> : null}
              </h3>
              <p className="mt-2 text-base text-brand-ink-muted">
                {PUBLIC_PLAN_SUMMARIES[plan.slug] ?? plan.description ?? "Para o momento atual da sua loja."}
              </p>
              <div className="mt-6 text-4xl font-bold tabular-nums">
                {plan.monthly_price !== null ? (
                  <>
                    {formatPrice(plan.monthly_price)}
                    <span className="text-lg font-medium text-brand-ink-muted">/mês</span>
                  </>
                ) : (
                  <span className="text-2xl">A definir</span>
                )}
              </div>
              <ul className="my-6 flex-1 space-y-3">
                {(plan.featureNames.length > 0 ? plan.featureNames.slice(0, 5) : ["Loja online"]).map((name) => (
                  <li className="flex items-start gap-2 text-base" key={name}>
                    <Check absoluteStrokeWidth aria-hidden="true" className="mt-1 shrink-0" size={16} strokeWidth={2} />
                    {name}
                  </li>
                ))}
              </ul>
              <Link
                className={
                  plan.is_featured
                    ? "inline-flex min-h-12 w-full items-center justify-center rounded-lg bg-brand-red px-5 text-base font-semibold text-brand-paper transition-[background-color,transform] duration-(--dur-state) hover:bg-brand-red-deep active:scale-[0.97]"
                    : "inline-flex min-h-12 w-full items-center justify-center rounded-lg border-2 border-brand-ink-fg px-5 text-base font-semibold text-brand-ink-fg transition-[background-color,transform] duration-(--dur-state) hover:bg-brand-ink-line active:scale-[0.97]"
                }
                href="/cadastro"
              >
                Começar com {plan.name}
              </Link>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
