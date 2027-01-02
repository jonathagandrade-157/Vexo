"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { togglePlanFeatureAction } from "@/features/commercial/actions";
import type { FeatureRow } from "@/features/commercial/data";
import { categoryLabel, toggleConfirmCopy } from "@/features/commercial/matrix-view";

/**
 * Recursos de UM plano, agrupados por categoria. Cada mudança pede confirmação dizendo quantas lojas do plano sentem e só
 * então chama `togglePlanFeatureAction` (INSERT/DELETE em `plan_features`); a fonte de verdade é sempre o banco, a tela
 * recarrega depois de gravar. Só o MASTER altera; o suporte vê as caixas travadas.
 */
export function PlanFeatureChecklist({
  planId,
  planName,
  storeCount,
  features,
  initialFeatureIds,
  canEdit,
}: {
  planId: string;
  planName: string;
  storeCount: number;
  features: FeatureRow[];
  initialFeatureIds: string[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const enabledIds = new Set(initialFeatureIds);
  const [pending, setPending] = useState<{ feature: FeatureRow; enable: boolean } | null>(null);
  const copy = pending ? toggleConfirmCopy({ planName, featureName: pending.feature.name, enable: pending.enable, stores: storeCount }) : null;

  const byCategory = new Map<string, FeatureRow[]>();
  for (const feature of features) {
    const category = categoryLabel(feature.category);
    byCategory.set(category, [...(byCategory.get(category) ?? []), feature]);
  }

  return (
    <div className="flex flex-col gap-6">
      {Array.from(byCategory.entries()).map(([category, categoryFeatures]) => (
        <div className="flex flex-col gap-2" key={category}>
          <h3 className="font-label text-label-sm text-on-surface-variant">{category}</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {categoryFeatures.map((feature) => {
              const checked = enabledIds.has(feature.id);
              return (
                <label
                  className={`flex items-center gap-3 rounded-lg border px-4 py-3 transition-colors ${canEdit ? "cursor-pointer" : "cursor-not-allowed"} ${
                    checked ? "border-tertiary/50 bg-tertiary-container/10" : "border-outline-variant/40 bg-surface-container-lowest"
                  } ${!feature.is_active ? "opacity-50" : ""}`}
                  data-feature={feature.key}
                  key={feature.id}
                >
                  <input
                    checked={checked}
                    className="h-4 w-4 accent-tertiary"
                    disabled={!canEdit}
                    onChange={(event) => setPending({ feature, enable: event.target.checked })}
                    type="checkbox"
                  />
                  <span className="flex flex-col">
                    <span className="font-body text-body-sm text-on-surface">
                      {feature.name}
                      {!feature.is_active ? " (desativado globalmente)" : ""}
                    </span>
                    <span className="font-body text-body-sm text-on-surface-variant">{feature.key}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      ))}

      {!canEdit ? (
        <p className="font-body text-body-sm text-on-surface-variant" data-testid="plan-readonly">
          Somente leitura: só administradores MASTER alteram os recursos do plano.
        </p>
      ) : null}

      <ConfirmDialog
        confirmLabel={copy?.confirmLabel}
        description={copy?.description ?? ""}
        onClose={() => setPending(null)}
        onConfirm={() => (pending ? togglePlanFeatureAction(planId, pending.feature.id, pending.enable) : Promise.resolve({ status: "error", message: "Nada a fazer." }))}
        onConfirmed={() => router.refresh()}
        open={pending !== null}
        title={copy?.title ?? ""}
      />
    </div>
  );
}
