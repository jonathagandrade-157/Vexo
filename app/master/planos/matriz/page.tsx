import type { Metadata } from "next";
import Link from "next/link";

import { PlanFeatureMatrix } from "@/components/master/plan-feature-matrix";
import { getPlanFeatureMatrix } from "@/features/commercial/data";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";

export const metadata: Metadata = { title: "Matriz de recursos — Only Seller Master" };

/** `/master/planos/matriz` (I-1) — todos os planos lado a lado com os interruptores de cada recurso. Só o MASTER grava. */
export default async function MasterPlanMatrixPage() {
  const [admin, { plans, features }] = await Promise.all([getCurrentPlatformAdmin(), getPlanFeatureMatrix()]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-tertiary" href="/master/planos">
          ← Planos
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Recursos por plano</h1>
        <p className="font-body text-body-md text-on-surface-variant">
          Ligue ou desligue cada recurso em cada plano. Antes de gravar, a tela diz quantas lojas sentem a mudança. Tudo fica na auditoria.
        </p>
      </div>
      <PlanFeatureMatrix canEdit={admin?.role === "MASTER"} features={features} plans={plans} />
    </div>
  );
}
