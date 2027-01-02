import { z } from "zod";
import { isValidCpfOrCnpj } from "@/lib/security/document-validation";

/**
 * Allowlist-style schemas (architecture §10/§18: "toda mutação valida com
 * schema Zod... allowlist explícita de campos" — mitigates mass
 * assignment) for the two forms this stage introduces. Field-level rules
 * mirror `criar_conta_e_elegibilidade_trial`.
 */
export const signUpSchema = z.object({
  storeName: z.string().trim().min(2, "Informe o nome da loja").max(120),
  fullName: z.string().trim().min(2, "Informe seu nome completo").max(120),
  email: z.string().trim().toLowerCase().email("E-mail inválido"),
  phone: z
    .string()
    .trim()
    .max(32, "Telefone inválido")
    .refine((v) => v.replace(/\D/g, "").length >= 10, "Telefone inválido"),
  document: z
    .string()
    .trim()
    .max(32, "CPF/CNPJ inválido")
    .refine(isValidCpfOrCnpj, "CPF/CNPJ inválido"),
  password: z.string().min(8, "A senha precisa ter pelo menos 8 caracteres"),
  acceptTerms: z.literal("on", {
    error: "É necessário aceitar os termos para continuar.",
  }),
});

export type SignUpInput = z.infer<typeof signUpSchema>;
/** Etapa 1 do cadastro (JON-222 visual 4, item B): a conta. */
export const signUpAccountSchema = signUpSchema.pick({ email: true, password: true, acceptTerms: true });
/**
 * Etapa 2: os dados da loja. O aceite só vem aqui quando não há prova da
 * etapa 1 para esta conta (quem retoma em outro navegador); a action decide.
 */
export const storeDetailsSchema = signUpSchema
  .pick({ storeName: true, fullName: true, phone: true, document: true })
  .extend({ acceptTerms: z.literal("on").optional() });
export type SignUpEcho = Partial<Record<"email" | "storeName" | "fullName" | "phone" | "document" | "acceptTerms", string>>;

export const signInSchema = z.object({
  email: z.string().trim().toLowerCase().email("E-mail inválido"),
  password: z.string().min(1, "Informe sua senha"),
});

export type SignInInput = z.infer<typeof signInSchema>;

export const resetPasswordRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email("E-mail inválido"),
});

export type ResetPasswordRequestInput = z.infer<typeof resetPasswordRequestSchema>;

/**
 * D7 — mesma regra mínima de senha do cadastro (`signUpSchema.password`,
 * min 8) — não inventa uma política comercial nova (maiúscula/símbolo/
 * etc.) que o resto do produto não exige. `.refine()` no nível do objeto
 * (não em cada campo) é o padrão Zod para "dois campos precisam
 * combinar" — mesmo princípio de `productSchema` (Etapa 7) validando
 * `promotionalPrice <= price` no nível do objeto.
 */
export const updatePasswordSchema = z
  .object({
    password: z.string().min(8, "A senha precisa ter pelo menos 8 caracteres"),
    confirmPassword: z.string().min(1, "Confirme a nova senha"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "As senhas não coincidem",
    path: ["confirmPassword"],
  });

export type UpdatePasswordInput = z.infer<typeof updatePasswordSchema>;

/**
 * Estados dos formulários + `initial*State` — vivem aqui, não em
 * `actions.ts`, porque um arquivo `"use server"` só pode exportar
 * funções async (qualquer outro export, como um objeto const, quebra o
 * build — https://nextjs.org/docs/messages/invalid-use-server-value).
 * Mesma separação já usada em `features/commercial/schema.ts`.
 */
export interface SignUpActionState {
  status: "idle" | "error";
  message?: string;
  fieldErrors?: Partial<Record<keyof SignUpInput, string>>;
  /** O que a pessoa digitou (nunca a senha), devolvido para o formulário não se apagar num erro. */
  values?: SignUpEcho;
}

export const initialSignUpState: SignUpActionState = { status: "idle" };

export interface SignInActionState {
  status: "idle" | "error";
  message?: string;
  /** A conta (ou o IP) está bloqueada: o formulário oferece "Redefinir senha" em destaque. */
  locked?: boolean;
  /** Depois da 1ª falha, a verificação anti-robô passa a ser o desafio visível. */
  challenge?: boolean;
  fieldErrors?: Partial<Record<keyof SignInInput, string>>;
}

export const initialSignInState: SignInActionState = { status: "idle" };

export interface ResetPasswordRequestState {
  status: "idle" | "error" | "success";
  message?: string;
  /** Em "success" de um pedido de código: o e-mail que a tela seguinte usa (o que a pessoa digitou). */
  email?: string;
  /** Segundos até poder pedir outro código (resposta de espera ou logo depois de enviar). */
  waitSeconds?: number;
}

export const initialResetPasswordRequestState: ResetPasswordRequestState = { status: "idle" };

/** Segunda tela da recuperação: o código de 6 dígitos do e-mail e a nova senha. */
export const resetWithCodeSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("E-mail inválido"),
    code: z
      .string()
      .transform((value) => value.replace(/\s/g, ""))
      .pipe(z.string().regex(/^\d{6}$/, "O código tem 6 dígitos")),
    password: z.string().min(8, "A senha precisa ter pelo menos 8 caracteres"),
    confirmPassword: z.string().min(1, "Confirme a nova senha"),
  })
  .refine((data) => data.password === data.confirmPassword, { message: "As senhas não coincidem", path: ["confirmPassword"] });

export type ResetWithCodeInput = z.infer<typeof resetWithCodeSchema>;

export interface ResetWithCodeState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: Partial<Record<keyof ResetWithCodeInput, string>>;
  /** O código foi invalidado (3 erros): a tela volta ao pedido de um código novo. */
  burned?: boolean;
}

export const initialResetWithCodeState: ResetWithCodeState = { status: "idle" };

export interface UpdatePasswordActionState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: Partial<Record<keyof UpdatePasswordInput, string>>;
}

export const initialUpdatePasswordState: UpdatePasswordActionState = { status: "idle" };

/** Trocar a senha com a sessão aberta: pede a senha atual OU o código enviado ao e-mail da conta. */
const newPasswordFields = {
  password: z.string().min(8, "A senha precisa ter pelo menos 8 caracteres"),
  confirmPassword: z.string().min(1, "Confirme a nova senha"),
};

export const changePasswordSchema = z
  .object({ currentPassword: z.string().min(1, "Informe a senha atual"), ...newPasswordFields })
  .refine((data) => data.password === data.confirmPassword, { message: "As senhas não coincidem", path: ["confirmPassword"] })
  .refine((data) => data.password !== data.currentPassword, { message: "A nova senha precisa ser diferente da atual", path: ["password"] });

export const changePasswordWithCodeSchema = z
  .object({
    code: z
      .string()
      .transform((value) => value.replace(/\s/g, ""))
      .pipe(z.string().regex(/^\d{6}$/, "O código tem 6 dígitos")),
    ...newPasswordFields,
  })
  .refine((data) => data.password === data.confirmPassword, { message: "As senhas não coincidem", path: ["confirmPassword"] });

export interface ChangePasswordState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: Partial<Record<"currentPassword" | "password" | "confirmPassword" | "code", string>>;
  /** Só no pedido do código: segundos até poder pedir outro. */
  waitSeconds?: number;
  /** Só no pedido do código: o código foi enviado e a tela pede o código. */
  codeSent?: boolean;
}

export const initialChangePasswordState: ChangePasswordState = { status: "idle" };
