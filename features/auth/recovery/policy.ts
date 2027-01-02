/**
 * K0 — recuperação de senha por código de 6 dígitos enviado por e-mail.
 * Números e textos, sem I/O (o master os vê em leitura em /master/configuracoes).
 *
 * A validade do código é do Supabase Auth (`otp_expiry`): 600 s no
 * `supabase/config.toml` local; em produção é o dono quem ajusta, no painel
 * do Supabase (registrado na JON-235). Este valor aqui só o descreve.
 */
export const RECOVERY_POLICY = {
  codeLength: 6,
  codeExpirySeconds: 600,
  /** Códigos errados por pedido: no 3º, o código é invalidado e é preciso pedir outro. */
  maxWrongCodes: 3,
  /** Espera entre pedidos, contada da emissão (igual exista a conta ou não). */
  resendWaitSeconds: 60,
  /** Pedidos por e-mail e por IP em 15 min: o limite `password_reset` que já existe (features/auth/rate-limit.ts). */
  requestsPerEmail: 3,
  requestsPerIp: 5,
  requestsWindowSeconds: 900,
} as const;

export const RECOVERY_REQUESTED_MESSAGE = "Se o e-mail estiver cadastrado, enviamos um código de 6 dígitos. Ele vale por 10 minutos.";
export const RECOVERY_WRONG_CODE_MESSAGE = "Código incorreto ou vencido. Confira o e-mail ou peça um novo código.";
export const RECOVERY_BURNED_MESSAGE = "Esse código foi invalidado por excesso de tentativas. Peça um novo código em instantes.";
export const RECOVERY_UNAVAILABLE_MESSAGE = "Não foi possível verificar o código agora. Tente novamente em instantes.";

export function recoveryWaitMessage(seconds: number): string {
  return `Aguarde ${seconds} s para pedir outro código.`;
}

export function recoveryPolicyRows(): { label: string; value: string }[] {
  return [
    { label: "Código por e-mail", value: `${RECOVERY_POLICY.codeLength} dígitos` },
    { label: "Validade do código", value: `${RECOVERY_POLICY.codeExpirySeconds / 60} minutos (Supabase Auth, otp_expiry)` },
    { label: "Códigos errados até invalidar", value: String(RECOVERY_POLICY.maxWrongCodes) },
    { label: "Espera para reenviar", value: `${RECOVERY_POLICY.resendWaitSeconds} s` },
    {
      label: "Pedidos por e-mail / por IP em 15 min",
      value: `${RECOVERY_POLICY.requestsPerEmail} / ${RECOVERY_POLICY.requestsPerIp}`,
    },
  ];
}
