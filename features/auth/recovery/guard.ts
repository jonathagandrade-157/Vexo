import "server-only";

import { cooldownRemaining, countRateLimit, startCooldown } from "@/lib/security/rate-limit";
import { RECOVERY_POLICY } from "./policy";

/**
 * Controle do código de recuperação, sobre as mesmas funções de contador
 * (sem migration). Chaves só com o HMAC do e-mail; nunca o e-mail.
 * Tudo vale igual para e-mail sem conta: o Auth também "envia" nesse caso
 * (sem mandar nada), e o contador não pode distinguir os dois.
 */
const key = {
  wait: (h: string) => `authrec:wait:${h}`,
  wrong: (h: string) => `authrec:wrong:${h}`,
};

/** Segundos que faltam da espera entre pedidos (0 = livre; `null` = contador fora do ar). */
export function resendWaitRemaining(emailKey: string): Promise<number | null> {
  return cooldownRemaining(key.wait(emailKey), RECOVERY_POLICY.resendWaitSeconds);
}

/** Depois de pedir o código: começa a espera e zera os erros (um código novo substitui o anterior no Auth). */
export async function markCodeIssued(emailKey: string): Promise<void> {
  await Promise.all([startCooldown(key.wait(emailKey)), startCooldown(key.wrong(emailKey))]);
}

/**
 * Conta o palpite ANTES de conferir (atômico, a corrida não ganha palpites
 * extras). `count` é o número deste palpite; acima do teto o código já está
 * invalidado. `null` = contador fora do ar.
 */
export async function countCodeAttempt(emailKey: string): Promise<{ count: number; burned: boolean } | null> {
  const counted = await countRateLimit(key.wrong(emailKey), RECOVERY_POLICY.codeExpirySeconds, RECOVERY_POLICY.maxWrongCodes);
  return counted ? { count: counted.count, burned: counted.count > RECOVERY_POLICY.maxWrongCodes } : null;
}

export async function clearCodeAttempts(emailKey: string): Promise<void> {
  await startCooldown(key.wrong(emailKey));
}

/**
 * Código invalidado por excesso de erros: o `generateLink` que o descarta
 * também conta como envio para o Auth (que só aceita novo e-mail depois do
 * intervalo mínimo). A espera recomeça agora, para o próximo pedido não cair
 * nessa janela e ficar sem e-mail.
 */
export async function markCodeBurned(emailKey: string): Promise<void> {
  await startCooldown(key.wait(emailKey));
}
