import { z } from "zod";

import { BUSINESS_TYPES } from "./step-definitions";

/**
 * JON-275 — os campos de marca da antiga etapa "seu-negocio" (nome, segmento, descrição, Instagram, WhatsApp, e-mail)
 * saíram do caminho do onboarding: são editados em Configurações → Minha loja (`features/settings/schema.ts`).
 */

/**
 * D12.2 — retorno de `completeOnboardingStepAction` (revisão/publicação —
 * não têm formulário próprio, só um botão "Continuar"). Chamado
 * diretamente (sem `useActionState`), mesmo
 * padrão de `removeProductImageAction`/`confirmProductImageUploadAction`
 * (features/products/actions.ts) — não é dispatch de `<form>`.
 */
export interface OnboardingStepActionState {
  status: "success" | "error";
  message?: string;
}

/**
 * D15.1.1 — etapa "segmento", nova primeira etapa do wizard. Aceita os 3
 * valores de `BUSINESS_TYPES` (mesmo CHECK do banco, migration
 * 20260817220093) mesmo só `ecommerce` tendo wizard implementado — a UI
 * (`BusinessTypeForm`) e a Server Action (`isSelectableBusinessType`,
 * `features/onboarding/business-type-choices.ts`) são quem restringem o
 * que é de fato selecionável hoje; o schema só valida o allowlist real da
 * coluna, mesmo padrão de `brandInfoSchema` antes desta mudança.
 */
export const businessTypeSchema = z.object({
  businessType: z.enum(BUSINESS_TYPES, { message: "Selecione o tipo do seu negócio" }),
});

export type BusinessTypeInput = z.infer<typeof businessTypeSchema>;

export interface BusinessTypeActionState {
  status: "idle" | "error";
  message?: string;
}

export const initialBusinessTypeState: BusinessTypeActionState = { status: "idle" };
