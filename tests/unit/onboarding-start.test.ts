import { beforeEach, describe, expect, it, vi } from "vitest";

const choices = vi.hoisted(() => ({
  list: [{ value: "ecommerce", label: "Loja/E-commerce", icon: "x", enabled: true }] as { value: string; label: string; icon: string; enabled: boolean }[],
}));

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/features/onboarding/resolve-tenant", () => ({ resolveOnboardingTenant: vi.fn() }));
vi.mock("@/features/onboarding/progress", () => ({
  markOnboardingStepProgress: vi.fn(),
  recomputeOnboardingCompletion: vi.fn(),
  resolveOnboardingState: vi.fn(),
}));
vi.mock("@/features/onboarding/business-type-choices", () => ({
  get BUSINESS_TYPE_CHOICES() {
    return choices.list;
  },
  isSelectableBusinessType: (value: string) => choices.list.some((choice) => choice.value === value && choice.enabled),
}));

import { startOnboardingAction } from "@/features/onboarding/actions";
import { markOnboardingStepProgress, recomputeOnboardingCompletion } from "@/features/onboarding/progress";
import { resolveOnboardingTenant } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

/** `redirect()` do Next lança um erro com o destino no digest. */
async function destination(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    const digest = (error as { digest?: string }).digest ?? "";
    const match = /^NEXT_REDIRECT;[^;]+;([^;]+);/.exec(digest);
    if (match) return match[1];
    throw error;
  }
  throw new Error("a ação terminou sem redirecionar");
}

function client(updateError: { message: string } | null = null) {
  const eq = vi.fn().mockResolvedValue({ error: updateError });
  const update = vi.fn().mockReturnValue({ eq });
  const from = vi.fn().mockReturnValue({ update });
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ from } as never);
  return { from, update, eq };
}

describe("startOnboardingAction (JON-260: sem a tela de escolha única)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    choices.list = [{ value: "ecommerce", label: "Loja/E-commerce", icon: "x", enabled: true }];
    vi.mocked(resolveOnboardingTenant).mockResolvedValue({ id: TENANT_ID, business_type: null } as never);
    vi.mocked(markOnboardingStepProgress).mockResolvedValue(true);
    vi.mocked(recomputeOnboardingCompletion).mockResolvedValue(true);
  });

  it("grava e-commerce pela sessão, fecha a etapa 'segmento' e segue para a próxima etapa", async () => {
    const db = client();

    await expect(destination(() => startOnboardingAction())).resolves.toBe("/onboarding");

    expect(resolveOnboardingTenant).toHaveBeenCalledWith(expect.anything(), true);
    expect(db.from).toHaveBeenCalledWith("tenants");
    expect(db.update).toHaveBeenCalledWith({ business_type: "ecommerce" });
    expect(db.eq).toHaveBeenCalledWith("id", TENANT_ID);
    expect(markOnboardingStepProgress).toHaveBeenCalledWith(TENANT_ID, "segmento", "completed");
    expect(recomputeOnboardingCompletion).toHaveBeenCalledWith(TENANT_ID);
  });

  it("não sobrescreve um tipo de negócio já definido", async () => {
    vi.mocked(resolveOnboardingTenant).mockResolvedValue({ id: TENANT_ID, business_type: "adega" } as never);
    const db = client();

    await expect(destination(() => startOnboardingAction())).resolves.toBe("/onboarding");

    expect(db.update).not.toHaveBeenCalled();
    expect(markOnboardingStepProgress).not.toHaveBeenCalled();
  });

  it("sem dono com onboarding pendente na sessão, não grava nada", async () => {
    vi.mocked(resolveOnboardingTenant).mockResolvedValue(null as never);
    const db = client();

    await expect(destination(() => startOnboardingAction())).resolves.toBe("/painel");

    expect(db.update).not.toHaveBeenCalled();
    expect(markOnboardingStepProgress).not.toHaveBeenCalled();
  });

  it("com mais de uma opção disponível, a escolha volta a ser da pessoa", async () => {
    choices.list = [
      { value: "ecommerce", label: "Loja/E-commerce", icon: "x", enabled: true },
      { value: "adega", label: "Adega", icon: "y", enabled: true },
    ];
    const db = client();

    await expect(destination(() => startOnboardingAction())).resolves.toBe("/onboarding");

    expect(db.update).not.toHaveBeenCalled();
  });

  it("falha ao gravar o tipo: cai na tela de sempre, sem fingir que avançou", async () => {
    client({ message: "boom" });

    await expect(destination(() => startOnboardingAction())).resolves.toBe("/onboarding/segmento");

    expect(markOnboardingStepProgress).not.toHaveBeenCalled();
  });

  it("falha ao marcar o progresso ou recalcular: cai na tela de sempre", async () => {
    client();
    vi.mocked(markOnboardingStepProgress).mockResolvedValue(false);
    await expect(destination(() => startOnboardingAction())).resolves.toBe("/onboarding/segmento");
    expect(recomputeOnboardingCompletion).not.toHaveBeenCalled();

    vi.mocked(markOnboardingStepProgress).mockResolvedValue(true);
    vi.mocked(recomputeOnboardingCompletion).mockResolvedValue(false);
    await expect(destination(() => startOnboardingAction())).resolves.toBe("/onboarding/segmento");
  });

  it("repetir o toque (duplo envio) não duplica nada: segunda vez já há tipo e só segue", async () => {
    const db = client();
    await expect(destination(() => startOnboardingAction())).resolves.toBe("/onboarding");
    vi.mocked(resolveOnboardingTenant).mockResolvedValue({ id: TENANT_ID, business_type: "ecommerce" } as never);
    await expect(destination(() => startOnboardingAction())).resolves.toBe("/onboarding");

    expect(db.update).toHaveBeenCalledTimes(1);
  });
});
