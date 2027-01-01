/**
 * K2 — quem precisa de qual passo do 2FA antes de entrar numa área. Função pura: quem chama traz o estado da sessão.
 *
 * - Com um fator TOTP verificado, a sessão precisa estar em aal2 (código digitado NESTA sessão), para qualquer pessoa.
 * - Sem fator, o master precisa ativar ("enroll") quando o ambiente exige (MFA_MASTER_REQUIRED=1 depois que o dono
 *   liga o MFA no projeto, JON-235) e o recurso está disponível; com a exigência desligada ou o recurso indisponível
 *   (tabela dos códigos de recuperação ainda não existe: janela de migration), entra com aviso ("degraded"). Assim
 *   ligar o código antes de o projeto aceitar TOTP nunca tranca o master para fora.
 * - Lojista sem fator: 2FA é opcional, segue normal.
 */
export type MfaAudience = "master" | "merchant";
export type MfaGate = "ok" | "verify" | "enroll" | "degraded";

export interface MfaGateInput {
  audience: MfaAudience;
  currentLevel: "aal1" | "aal2" | null;
  hasVerifiedFactor: boolean;
  /** O ambiente exige que todo master tenha 2FA. */
  masterRequired: boolean;
  /** O recurso funciona de ponta a ponta (recuperação gravável). */
  available: boolean;
}

export function decideMfaGate(input: MfaGateInput): MfaGate {
  if (input.hasVerifiedFactor) return input.currentLevel === "aal2" ? "ok" : "verify";
  if (input.audience === "merchant") return "ok";
  if (!input.masterRequired) return "degraded";
  return input.available ? "enroll" : "degraded";
}

/** Aviso que o master vê enquanto o 2FA dele ainda não é exigido. */
export const MASTER_DEGRADED_MESSAGE =
  "O 2FA ainda não é exigido para administradores neste ambiente. Ative o seu agora em Segurança da conta.";
