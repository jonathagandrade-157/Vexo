"use server";

import { redirect } from "next/navigation";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { BUSINESS_TYPE_CHOICES, isSelectableBusinessType } from "./business-type-choices";
import { markOnboardingStepProgress, recomputeOnboardingCompletion, resolveOnboardingState, type OnboardingState } from "./progress";
import { resolveOnboardingTenant } from "./resolve-tenant";
import {
  businessTypeSchema,
  initialBusinessTypeState,
  type BusinessTypeActionState,
  type OnboardingStepActionState,
} from "./schema";
import { isStepReachable } from "./progress-logic";
import type { BusinessType, OnboardingStepDefinition } from "./step-definitions";

/**
 * D15.1.1 — nova primeira etapa do wizard ("segmento"): grava
 * `tenants.business_type` sozinha, antes de qualquer outro dado de marca.
 * Mesmo padrão de segurança de `saveBrandInfoAction`: tenant resolvido só
 * pela sessão (`resolveOnboardingTenant`), nunca por um campo do
 * formulário — fecha o mesmo cenário de IDOR/tenant hopping.
 *
 * O schema (`businessTypeSchema`) aceita os 3 valores de `BUSINESS_TYPES`
 * (mesmo CHECK do banco), mas só `ecommerce` tem wizard implementado
 * (`ONBOARDING_STEPS`) — por isso a checagem extra com
 * `isSelectableBusinessType` abaixo: mesmo que a UI (`BusinessTypeForm`)
 * só deixe clicar em "e-commerce", esta action nunca confia nisso e
 * rejeita qualquer outro valor de novo aqui, ainda que ele seja
 * estruturalmente válido para a coluna.
 */
export async function saveBusinessTypeAction(
  _prevState: BusinessTypeActionState,
  formData: FormData,
): Promise<BusinessTypeActionState> {
  const parsed = businessTypeSchema.safeParse({ businessType: formData.get("businessType") });
  if (!parsed.success) {
    return { status: "error", message: "Selecione o tipo do seu negócio." };
  }

  if (!isSelectableBusinessType(parsed.data.businessType)) {
    return { status: "error", message: "Este tipo de negócio ainda não está disponível. Em breve!" };
  }

  const supabase = await createSupabaseServerClient();

  const tenant = await resolveOnboardingTenant(supabase, true);
  if (!tenant) {
    redirect("/painel");
  }

  const saved = await persistBusinessType(supabase, tenant.id, parsed.data.businessType);
  if (saved.status === "error") return saved;

  redirect("/onboarding");
}

/**
 * JON-260 — grava o tipo do negócio e fecha a etapa "segmento". É a mesma
 * gravação de `saveBusinessTypeAction` (um UPDATE pela sessão, sob a RLS, e
 * as mesmas duas marcações de progresso), extraída para não existirem dois
 * caminhos diferentes. Não é exportada como Server Action.
 */
async function persistBusinessType(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  tenantId: string,
  businessType: BusinessType,
): Promise<BusinessTypeActionState> {
  const { error } = await supabase.from("tenants").update({ business_type: businessType }).eq("id", tenantId);

  if (error) {
    return {
      status: "error",
      message: "Não foi possível salvar o tipo do seu negócio. Tente novamente.",
    };
  }

  const progressSaved = await markOnboardingStepProgress(tenantId, "segmento", "completed");
  if (!progressSaved) {
    return { status: "error", message: "O tipo foi salvo, mas não foi possível avançar. Tente novamente." };
  }

  const completionRecomputed = await recomputeOnboardingCompletion(tenantId);
  if (!completionRecomputed) {
    return { status: "error", message: "O tipo foi salvo, mas não foi possível atualizar o onboarding. Tente novamente." };
  }

  return initialBusinessTypeState;
}

/**
 * JON-260 — "Configurar minha loja" (tela do teste grátis) sem a tela de
 * escolha única. Hoje o produto só oferece e-commerce (`BUSINESS_TYPE_CHOICES`
 * tem uma opção): a tela "Loja online" só pedia para confirmar o que já vinha
 * marcado, um toque e uma tela sem decisão. Aqui a confirmação é feita pela
 * pessoa ao tocar no botão, e o fluxo segue para a primeira etapa que pede
 * algo de verdade.
 *
 * Mesmas garantias da etapa: o tenant vem só da sessão
 * (`resolveOnboardingTenant`, dono com onboarding pendente), a gravação é a
 * mesma (`persistBusinessType`, sob a RLS) e o valor nunca vem do formulário.
 * Nunca sobrescreve um tipo já definido, e só age quando há exatamente uma
 * opção disponível: com mais de uma, a escolha volta a ser da pessoa. Qualquer
 * falha cai na tela de sempre (/onboarding/segmento), que continua existindo.
 */
export async function startOnboardingAction(): Promise<void> {
  const choices = BUSINESS_TYPE_CHOICES.filter((choice) => choice.enabled);

  const supabase = await createSupabaseServerClient();
  const tenant = await resolveOnboardingTenant(supabase, true);
  if (!tenant) redirect("/painel");

  const [only] = choices;
  if (tenant.business_type || choices.length !== 1 || !only) redirect("/onboarding");

  const saved = await persistBusinessType(supabase, tenant.id, only.value);
  redirect(saved.status === "error" ? "/onboarding/segmento" : "/onboarding");
}

/**
 * D12.2.1 — validação de `completeOnboardingStepAction`: 1) tenant
 * resolvido pela sessão, restrito a
 * OWNER com onboarding pendente (mesmo `resolveOnboardingTenant` da
 * etapa "seu-negocio" — quem não é OWNER, ou já concluiu onboarding, não
 * chega a marcar etapa nenhuma por aqui); 2) `stepKey` precisa pertencer
 * à definição real do `business_type` deste tenant
 * (`getStepsForBusinessType`, dentro de `resolveOnboardingState`) — uma
 * key de outra definição, ou inventada, é rejeitada; 3) `isStepReachable`
 * — toda etapa `required` ANTES desta já precisa estar satisfeita, senão
 * a etapa é rejeitada (fecha "pular etapas" / "acessar
 * /onboarding/publicar direto"). Nunca exportada como Server Action.
 */
async function resolveStepForAction(
  stepKey: string,
): Promise<{ tenantId: string; state: OnboardingState; step: OnboardingStepDefinition } | { error: string }> {
  const supabase = await createSupabaseServerClient();

  const tenant = await resolveOnboardingTenant(supabase, true);
  if (!tenant) {
    return { error: "Nenhuma loja pendente de configuração para esta conta." };
  }

  let state: OnboardingState;
  try {
    state = await resolveOnboardingState(supabase, tenant.id);
  } catch {
    return { error: "Não foi possível carregar o progresso do onboarding. Tente novamente." };
  }

  const step = state.steps.find((s) => s.key === stepKey);
  if (!step) {
    return { error: "Etapa inválida." };
  }
  if (!isStepReachable(state.steps, state.progress, stepKey)) {
    return { error: "Conclua as etapas anteriores primeiro." };
  }

  return { tenantId: tenant.id, state, step };
}

/**
 * D12.2.1 — confirma ("Continuar") uma etapa "review"/"publish"
 * (as etapas de dados têm
 * `saveBrandInfoAction` própria por gravar dado real). Chamada
 * diretamente do cliente (sem `useActionState`/`<form>`), mesmo padrão
 * de `removeProductImageAction`/`confirmProductImageUploadAction`
 * (features/products/actions.ts) — não há dado de formulário aqui, só a
 * confirmação de que o lojista concluiu aquela etapa.
 *
 * A etapa nunca pode ser do tipo "data" — evita que esta action vire um
 * atalho para "concluir" uma etapa que precisa salvar dado real.
 */
export async function completeOnboardingStepAction(stepKey: string): Promise<OnboardingStepActionState> {
  const resolved = await resolveStepForAction(stepKey);
  if ("error" in resolved) return { status: "error", message: resolved.error };
  if (resolved.step.kind === "data") {
    return { status: "error", message: "Esta etapa precisa ser preenchida no próprio formulário." };
  }

  const progressSaved = await markOnboardingStepProgress(resolved.tenantId, stepKey, "completed");
  if (!progressSaved) {
    return { status: "error", message: "Não foi possível salvar esta etapa. Tente novamente." };
  }

  const completionRecomputed = await recomputeOnboardingCompletion(resolved.tenantId);
  if (!completionRecomputed) {
    return { status: "error", message: "Não foi possível atualizar o onboarding. Tente novamente." };
  }

  return { status: "success" };
}

/**
 * Deixa para depois somente uma etapa explicitamente marcada como
 * `skippable`. O status continua distinto de `completed`, permitindo
 * revisar e preencher a etapa posteriormente.
 */
export async function skipOnboardingStepAction(stepKey: string): Promise<OnboardingStepActionState> {
  const resolved = await resolveStepForAction(stepKey);
  if ("error" in resolved) return { status: "error", message: resolved.error };
  if (!resolved.step.skippable) {
    return { status: "error", message: "Esta etapa não pode ser pulada." };
  }

  const progressSaved = await markOnboardingStepProgress(resolved.tenantId, stepKey, "skipped");
  if (!progressSaved) {
    return { status: "error", message: "Não foi possível pular esta etapa. Tente novamente." };
  }

  const completionRecomputed = await recomputeOnboardingCompletion(resolved.tenantId);
  if (!completionRecomputed) {
    return { status: "error", message: "Não foi possível atualizar o onboarding. Tente novamente." };
  }

  return { status: "success" };
}
