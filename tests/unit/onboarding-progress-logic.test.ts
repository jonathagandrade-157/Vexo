import { describe, expect, it } from "vitest";

import { BUSINESS_TYPE_CHOICES, isSelectableBusinessType } from "@/features/onboarding/business-type-choices";
import { withLegacyBusinessTypeCompletion } from "@/features/onboarding/legacy-business-type";
import {
  calculateOnboardingProgress,
  describeStepPosition,
  isOnboardingComplete,
  isStepReachable,
  resolveCurrentStepKey,
  resolveNextStepKey,
  resolvePreviousStepKey,
  type StepProgressEntry,
  type StepProgressStatus,
} from "@/features/onboarding/progress-logic";
import {
  getStepsForBusinessType,
  hasOnboardingWizard,
  isBusinessType,
  ONBOARDING_STEPS,
  type OnboardingStepDefinition,
} from "@/features/onboarding/step-definitions";

const ECOMMERCE_STEPS = getStepsForBusinessType("ecommerce");

function entry(stepKey: string, status: StepProgressStatus | null = "completed"): StepProgressEntry {
  return { stepKey, status, completedAt: status ? "2026-01-01T00:00:00.000Z" : null };
}

function resolveUpTo(stepKey: string, status: StepProgressStatus = "completed"): StepProgressEntry[] {
  const index = ECOMMERCE_STEPS.findIndex((step) => step.key === stepKey);
  return ECOMMERCE_STEPS.slice(0, index + 1).map((step) => entry(step.key, status));
}

describe("ONBOARDING_STEPS.ecommerce", () => {
  it("mantém somente as duas etapas que executam uma ação real (JON-275: sem telas de passagem)", () => {
    expect(ECOMMERCE_STEPS.map((step) => step.key)).toEqual(["segmento", "publicar"]);
    expect(ECOMMERCE_STEPS.map((step) => step.kind)).toEqual(["data", "publish"]);
  });

  it("não tem mais as etapas 'seu-negocio' e 'revisar' (viraram Configurações e a tela única de publicar)", () => {
    expect(ECOMMERCE_STEPS.map((step) => step.key)).not.toEqual(expect.arrayContaining(["seu-negocio"]));
    expect(ECOMMERCE_STEPS.map((step) => step.key)).not.toEqual(expect.arrayContaining(["revisar"]));
  });

  it("não mantém etapas que apenas simulavam configuração", () => {
    expect(ECOMMERCE_STEPS.map((step) => step.key)).not.toEqual(
      expect.arrayContaining(["identidade", "produtos", "categorias", "pagamentos", "entrega"]),
    );
  });

  it("tem keys únicas e nenhuma etapa do caminho é pulável", () => {
    const keys = ECOMMERCE_STEPS.map((step) => step.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => !/^\d+$/.test(key))).toBe(true);
    expect(ECOMMERCE_STEPS.every((step) => step.required)).toBe(true);
    expect(ECOMMERCE_STEPS.map((step) => [step.key, step.skippable])).toEqual([
      ["segmento", false],
      ["publicar", false],
    ]);
  });

  it("mantém apenas e-commerce com wizard disponível", () => {
    expect(hasOnboardingWizard("ecommerce")).toBe(true);
    expect(hasOnboardingWizard("restaurant")).toBe(false);
    expect(hasOnboardingWizard("adega")).toBe(false);
    expect(ONBOARDING_STEPS.restaurant).toBeUndefined();
    expect(ONBOARDING_STEPS.adega).toBeUndefined();
  });
});

describe("business-type-choices", () => {
  it("exibe exclusivamente e-commerce no produto VEXO", () => {
    expect(BUSINESS_TYPE_CHOICES.map((choice) => choice.value)).toEqual(["ecommerce"]);
    expect(isSelectableBusinessType("ecommerce")).toBe(true);
    expect(isSelectableBusinessType("restaurant")).toBe(false);
    expect(isSelectableBusinessType("adega")).toBe(false);
  });

  it("valida somente os tipos persistidos pelo banco", () => {
    expect(isBusinessType("ecommerce")).toBe(true);
    expect(isBusinessType("restaurant")).toBe(true);
    expect(isBusinessType("adega")).toBe(true);
    expect(isBusinessType("padaria")).toBe(false);
    expect(isBusinessType(null)).toBe(false);
  });
});

describe("withLegacyBusinessTypeCompletion", () => {
  it("não sintetiza progresso sem business_type", () => {
    expect(withLegacyBusinessTypeCompletion(null, [])).toEqual([]);
  });

  it("sintetiza segmento para tenant legado que já tinha business_type", () => {
    const result = withLegacyBusinessTypeCompletion("ecommerce", [entry("seu-negocio")]);
    expect(result).toContainEqual({ stepKey: "segmento", status: "completed", completedAt: null });
  });

  it("não duplica uma linha real de segmento", () => {
    const real = entry("segmento");
    const result = withLegacyBusinessTypeCompletion("ecommerce", [real, entry("seu-negocio")]);
    expect(result.filter((progress) => progress.stepKey === "segmento")).toEqual([real]);
  });
});

describe("navegação e conclusão do onboarding", () => {
  it("começa em segmento e avança para publicar somente quando segmento foi concluída", () => {
    expect(resolveCurrentStepKey(ECOMMERCE_STEPS, [])).toBe("segmento");
    expect(isStepReachable(ECOMMERCE_STEPS, [], "publicar")).toBe(false);
    expect(resolveCurrentStepKey(ECOMMERCE_STEPS, [entry("segmento")])).toBe("publicar");
    expect(isStepReachable(ECOMMERCE_STEPS, [entry("segmento")], "publicar")).toBe(true);
  });

  it("só conclui depois de publicar", () => {
    expect(isOnboardingComplete(ECOMMERCE_STEPS, resolveUpTo("segmento"))).toBe(false);
    expect(isOnboardingComplete(ECOMMERCE_STEPS, resolveUpTo("publicar"))).toBe(true);
  });

  it("protege acesso direto a etapas futuras e keys removidas (links antigos)", () => {
    expect(isStepReachable(ECOMMERCE_STEPS, [], "publicar")).toBe(false);
    expect(isStepReachable(ECOMMERCE_STEPS, resolveUpTo("publicar"), "produtos")).toBe(false);
    expect(isStepReachable(ECOMMERCE_STEPS, resolveUpTo("publicar"), "seu-negocio")).toBe(false);
    expect(isStepReachable(ECOMMERCE_STEPS, resolveUpTo("publicar"), "revisar")).toBe(false);
  });

  it("resolve próxima e anterior pela definição atual", () => {
    expect(resolveNextStepKey(ECOMMERCE_STEPS, "segmento")).toBe("publicar");
    expect(resolvePreviousStepKey(ECOMMERCE_STEPS, "publicar")).toBe("segmento");
    expect(resolveNextStepKey(ECOMMERCE_STEPS, "publicar")).toBeNull();
    expect(resolvePreviousStepKey(ECOMMERCE_STEPS, "segmento")).toBeNull();
  });

  it("calcula posição e progresso com duas etapas", () => {
    expect(describeStepPosition(ECOMMERCE_STEPS, "publicar")).toEqual({ stepNumber: 2, totalSteps: 2, percentage: 100 });
    expect(calculateOnboardingProgress(ECOMMERCE_STEPS, [])).toMatchObject({
      totalSteps: 2,
      currentStepNumber: 1,
      currentStepKey: "segmento",
      percentage: 50,
      isComplete: false,
    });
    expect(calculateOnboardingProgress(ECOMMERCE_STEPS, resolveUpTo("publicar"))).toMatchObject({
      totalSteps: 2,
      currentStepNumber: 2,
      currentStepKey: "publicar",
      percentage: 100,
      resolvedRequiredCount: 2,
      completedRequiredCount: 2,
      isComplete: true,
    });
  });

  it("retorna estados seguros para definição vazia ou key desconhecida", () => {
    expect(getStepsForBusinessType(null)).toEqual([]);
    expect(resolveCurrentStepKey([], [])).toBeNull();
    expect(isOnboardingComplete([], [])).toBe(false);
    expect(resolveNextStepKey(ECOMMERCE_STEPS, "inexistente")).toBeNull();
    expect(resolvePreviousStepKey(ECOMMERCE_STEPS, "inexistente")).toBeNull();
    expect(describeStepPosition(ECOMMERCE_STEPS, "inexistente")).toBeNull();
  });

  it.each([
    ["segmento", 1, 50],
    ["publicar", 2, 100],
  ] as const)("descreve a posição de %s", (stepKey, stepNumber, percentage) => {
    expect(describeStepPosition(ECOMMERCE_STEPS, stepKey)).toEqual({ stepNumber, totalSteps: 2, percentage });
  });

  it.each(["segmento", "publicar"])(
    "não considera o fluxo concluído quando a etapa obrigatória %s está skipped",
    (skippedKey) => {
      const progress = resolveUpTo("publicar").map((item) =>
        item.stepKey === skippedKey ? entry(skippedKey, "skipped") : item,
      );
      expect(isOnboardingComplete(ECOMMERCE_STEPS, progress)).toBe(false);
    },
  );

  // JON-275 — quem retoma o onboarding pela metade, inclusive com linhas antigas de etapas que saíram da definição.
  it.each([
    ["do zero", [], "segmento"],
    ["com segmento feito", [entry("segmento")], "publicar"],
    ["com o antigo 'seu-negocio' feito e sem segmento", [entry("seu-negocio")], "segmento"],
    ["com segmento e o antigo 'seu-negocio' feito", [entry("segmento"), entry("seu-negocio")], "publicar"],
    ["com segmento e o antigo 'seu-negocio' pulado", [entry("segmento"), entry("seu-negocio", "skipped")], "publicar"],
    ["com segmento, 'seu-negocio' e 'revisar' feitos", [entry("segmento"), entry("seu-negocio"), entry("revisar")], "publicar"],
    ["com segmento e só o antigo 'revisar' pulado", [entry("segmento"), entry("revisar", "skipped")], "publicar"],
  ] as const)("retoma %s na etapa pendente real", (_name, progress, expected) => {
    expect(resolveCurrentStepKey(ECOMMERCE_STEPS, progress)).toBe(expected);
  });

  it("linhas antigas de 'seu-negocio' e 'revisar' nunca contam para concluir nem bloqueiam", () => {
    const stale = [entry("seu-negocio"), entry("revisar")];
    expect(isOnboardingComplete(ECOMMERCE_STEPS, stale)).toBe(false);
    expect(isOnboardingComplete(ECOMMERCE_STEPS, [...stale, entry("segmento"), entry("publicar")])).toBe(true);
    expect(calculateOnboardingProgress(ECOMMERCE_STEPS, [...stale, entry("segmento")])).toMatchObject({
      totalSteps: 2,
      resolvedRequiredCount: 1,
      currentStepKey: "publicar",
      isComplete: false,
    });
  });

  it("tenant com tipo gravado e linha antiga 'seu-negocio' (sem linha de segmento) retoma em publicar", () => {
    const progress = withLegacyBusinessTypeCompletion("ecommerce", [entry("seu-negocio")]);
    expect(resolveCurrentStepKey(ECOMMERCE_STEPS, progress)).toBe("publicar");
  });
});

describe("motor genérico de etapas puláveis", () => {
  const STEPS: readonly OnboardingStepDefinition[] = [
    { key: "dados", title: "Dados", description: "Dados", required: true, skippable: false, kind: "data" },
    { key: "opcional", title: "Opcional", description: "Opcional", required: true, skippable: true, kind: "review" },
    { key: "fim", title: "Fim", description: "Fim", required: true, skippable: false, kind: "publish" },
  ];

  it("continua tratando skipped como resolvido somente em definição que permite pular", () => {
    const progress = [entry("dados"), entry("opcional", "skipped")];
    expect(isStepReachable(STEPS, progress, "fim")).toBe(true);
    expect(calculateOnboardingProgress(STEPS, progress)).toMatchObject({
      resolvedRequiredCount: 2,
      completedRequiredCount: 1,
      currentStepKey: "fim",
    });
  });

  it("não deixa skipped satisfazer uma etapa não pulável", () => {
    expect(isStepReachable(STEPS, [entry("dados", "skipped")], "opcional")).toBe(false);
    expect(isOnboardingComplete(STEPS, [entry("dados", "skipped"), entry("opcional"), entry("fim")])).toBe(false);
  });

  it("preserva diferença entre quantidade resolvida e concluída", () => {
    const summary = calculateOnboardingProgress(STEPS, [entry("dados"), entry("opcional", "skipped"), entry("fim")]);
    expect(summary).toMatchObject({
      resolvedRequiredCount: 3,
      completedRequiredCount: 2,
      isComplete: true,
    });
  });

  it("mantém uma etapa pulada alcançável para revisão futura", () => {
    expect(isStepReachable(STEPS, [entry("dados"), entry("opcional", "skipped")], "opcional")).toBe(true);
  });
});
