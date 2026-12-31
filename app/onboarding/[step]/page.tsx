import type { Metadata } from "next";
import { redirect } from "next/navigation";

import {
  OnboardingWizardShell,
  type OnboardingStepNavigationItem,
} from "@/components/onboarding/onboarding-wizard-shell";
import {
  describeStepPosition,
  isStepReachable,
  resolvePreviousStepKey,
  type StepProgressEntry,
} from "@/features/onboarding/progress-logic";
import { currentStepKeyOf, isReachable, resolveOnboardingState } from "@/features/onboarding/progress";
import { resolveOnboardingTenant } from "@/features/onboarding/resolve-tenant";
import { getStepsForBusinessType, type OnboardingStepDefinition } from "@/features/onboarding/step-definitions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { BusinessTypeForm } from "../business-type-form";
import { PublicarStepContent } from "./publicar-step-content";

export const metadata: Metadata = { title: "Configurar minha loja — Only Seller" };

function buildStepNavigation(
  steps: readonly OnboardingStepDefinition[],
  progress: readonly StepProgressEntry[],
  currentStepKey: string,
): OnboardingStepNavigationItem[] {
  return steps.map((step) => {
    const savedStatus = progress.find((entry) => entry.stepKey === step.key)?.status;
    const reachable = isStepReachable(steps, progress, step.key);
    const status: OnboardingStepNavigationItem["status"] =
      step.key === currentStepKey
        ? "current"
        : savedStatus === "completed"
          ? "completed"
          : savedStatus === "skipped"
            ? "skipped"
            : reachable
              ? "available"
              : "locked";

    return {
      key: step.key,
      title: step.title,
      href: reachable ? `/onboarding/${step.key}` : undefined,
      status,
    };
  });
}

/**
 * D12.2/JON-275 — dispatcher único de `/onboarding/{step}`. Nunca confia em
 * `step` (o segmento de rota) para decidir o que renderizar sem antes
 * validar contra o estado real do tenant (SEGURANÇA DE ROTAS, D12.2):
 *
 * 1. sessão + tenant OWNER com onboarding pendente (mesmo gate de
 *    sempre) — sem isso, nem chega a olhar `step`.
 * 2. sem `business_type` ainda: só "segmento" é servido (é ela quem define
 *    `business_type`); qualquer outra chave vai para lá.
 * 3. onboarding já completo (todas as `required` concluídas) → /painel
 *    (nunca mostra uma etapa depois de tudo pronto).
 * 4. `step` que não é a etapa pendente atual — chave de outro
 *    `business_type`, inventada, ou de um link antigo (`/onboarding/seu-negocio`,
 *    `/onboarding/revisar`, `/onboarding/segmento` com o tipo já gravado) — OU
 *    ainda não alcançável (etapa `required` anterior pendente) → redireciona
 *    para a etapa atual real. Nunca 404 e nunca uma tela de passagem.
 */
export default async function OnboardingStepPage({ params }: { params: Promise<{ step: string }> }) {
  const { step: stepKey } = await params;
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const tenant = await resolveOnboardingTenant(supabase, true);
  if (!tenant) {
    const completedTenant = await resolveOnboardingTenant(supabase, false);
    redirect(completedTenant ? "/painel" : "/sem-loja");
  }

  if (stepKey === "segmento" && !tenant.business_type) {
    // A tela de escolha só existe para quem ainda não tem `business_type` (hoje só se o início automático falhou, ou se
    // houver mais de um tipo disponível). A barra/"Etapa X de Y" usam a definição de 'ecommerce' como referência.
    const displaySteps = getStepsForBusinessType("ecommerce");
    const position = describeStepPosition(displaySteps, "segmento") ?? { stepNumber: 1, totalSteps: displaySteps.length || 1, percentage: 0 };

    return (
      <OnboardingWizardShell
        currentStepNumber={position.stepNumber}
        description="A Only Seller organiza catálogo, pedidos e checkout para sua loja online."
        percentage={position.percentage}
        stepNavigation={buildStepNavigation(displaySteps, [], "segmento")}
        title="Vamos configurar sua loja online"
        totalSteps={position.totalSteps}
      >
        <BusinessTypeForm />
      </OnboardingWizardShell>
    );
  }

  if (!tenant.business_type) {
    redirect("/onboarding/segmento");
  }

  const state = await resolveOnboardingState(supabase, tenant.id);

  if (state.summary.isComplete) redirect("/painel");

  const step = state.steps.find((s) => s.key === stepKey);
  if (!step || step.kind !== "publish" || !isReachable(state, stepKey)) {
    const currentKey = currentStepKeyOf(state) ?? "segmento";
    redirect(`/onboarding/${currentKey}`);
  }

  const position = describeStepPosition(state.steps, stepKey)!;
  const backKey = resolvePreviousStepKey(state.steps, stepKey);
  const backHref = backKey ? `/onboarding/${backKey}` : undefined;

  return (
    <OnboardingWizardShell
      backHref={backHref}
      currentStepNumber={position.stepNumber}
      description={step.description}
      percentage={position.percentage}
      stepNavigation={buildStepNavigation(state.steps, state.progress, stepKey)}
      title={step.title}
      totalSteps={position.totalSteps}
    >
      <PublicarStepContent tenant={tenant} />
    </OnboardingWizardShell>
  );
}
