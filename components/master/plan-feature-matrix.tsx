"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { togglePlanFeatureAction } from "@/features/commercial/actions";
import type { MatrixFeature, MatrixPlan } from "@/features/commercial/data";
import { categoryLabel, toggleConfirmCopy } from "@/features/commercial/matrix-view";

interface Pending {
  plan: MatrixPlan;
  feature: MatrixFeature;
  enable: boolean;
}

/**
 * Matriz plano × recurso (I-1): uma linha por recurso, um interruptor por plano. Quem muda é só o MASTER; o suporte vê a
 * mesma matriz sem poder mexer. Cada mudança pede confirmação dizendo quantas lojas sentem e só grava depois (a auditoria
 * fica por conta dos gatilhos de `plan_features`).
 */
export function PlanFeatureMatrix({ plans, features, canEdit }: { plans: MatrixPlan[]; features: MatrixFeature[]; canEdit: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState<Pending | null>(null);
  const copy = pending ? toggleConfirmCopy({ planName: pending.plan.name, featureName: pending.feature.name, enable: pending.enable, stores: pending.plan.storeCount }) : null;

  const byCategory = new Map<string, MatrixFeature[]>();
  for (const feature of features) byCategory.set(categoryLabel(feature.category), [...(byCategory.get(categoryLabel(feature.category)) ?? []), feature]);

  return (
    <div className="flex flex-col gap-6" data-testid="plan-matrix">
      <div className="hidden gap-3 px-4 md:grid" style={{ gridTemplateColumns: `minmax(0,1.6fr) repeat(${plans.length}, minmax(0,1fr))` }}>
        <span className="font-label text-label-sm text-on-surface-variant">Recurso</span>
        {plans.map((plan) => (
          <span className="flex flex-col font-label text-label-sm text-on-surface-variant" key={plan.id}>
            <span className="text-on-surface">{plan.name}</span>
            <span>{plan.storeCount} {plan.storeCount === 1 ? "loja" : "lojas"}{plan.isActive ? "" : " · inativo"}</span>
          </span>
        ))}
      </div>

      {Array.from(byCategory.entries()).map(([category, items]) => (
        <section aria-label={category} className="flex flex-col gap-2" key={category}>
          <h3 className="font-label text-label-sm text-on-surface-variant">{category}</h3>
          <ul className="flex flex-col gap-2">
            {items.map((feature) => (
              <li
                className="rounded-lg border border-outline-variant/40 bg-surface-container-lowest px-4 py-3"
                data-feature={feature.key}
                data-testid="matrix-row"
                key={feature.id}
              >
                <div className="md:grid md:items-center md:gap-3" style={{ gridTemplateColumns: `minmax(0,1.6fr) repeat(${plans.length}, minmax(0,1fr))` }}>
                  <div className="mb-2 flex flex-col md:mb-0">
                    <span className="font-body text-body-sm text-on-surface">
                      {feature.name}
                      {!feature.isActive ? " (desativado globalmente)" : ""}
                    </span>
                    <span className="font-body text-body-sm text-on-surface-variant">{feature.key}</span>
                  </div>
                  {plans.map((plan) => {
                    const on = feature.enabledPlanIds.includes(plan.id);
                    return (
                      <div className="flex items-center justify-between gap-3 py-1 md:justify-start" key={plan.id}>
                        <span className="font-body text-body-sm text-on-surface-variant md:sr-only">{plan.name}</span>
                        <button
                          aria-checked={on}
                          aria-label={`${plan.name}: ${feature.name}`}
                          className={`relative h-7 w-12 shrink-0 rounded-full border transition-colors duration-(--dur-state) disabled:cursor-not-allowed disabled:opacity-60 ${
                            on ? "border-tertiary bg-tertiary-container" : "border-outline-variant bg-surface-container-highest"
                          }`}
                          data-plan={plan.slug}
                          data-state={on ? "on" : "off"}
                          data-testid="matrix-switch"
                          disabled={!canEdit}
                          onClick={() => setPending({ plan, feature, enable: !on })}
                          role="switch"
                          type="button"
                        >
                          <span
                            className={`absolute top-0.5 h-5 w-5 rounded-full bg-on-surface transition-[left] duration-(--dur-state) ${on ? "left-[1.625rem]" : "left-0.5"}`}
                          />
                          <span className="sr-only">{on ? "Ligado" : "Desligado"}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {!canEdit ? (
        <p className="font-body text-body-sm text-on-surface-variant" data-testid="matrix-readonly">
          Somente leitura: só administradores MASTER alteram a matriz.
        </p>
      ) : null}

      <ConfirmDialog
        confirmLabel={copy?.confirmLabel}
        description={copy?.description ?? ""}
        onClose={() => setPending(null)}
        onConfirm={() => (pending ? togglePlanFeatureAction(pending.plan.id, pending.feature.id, pending.enable) : Promise.resolve({ status: "error", message: "Nada a fazer." }))}
        onConfirmed={() => router.refresh()}
        open={pending !== null}
        title={copy?.title ?? ""}
      />
    </div>
  );
}
