import { createHmac } from "node:crypto";

/** RFC 6238 (TOTP, SHA-1, 6 dígitos, 30 s) calculado no próprio teste: o e2e age como o aplicativo autenticador. */
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(input: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of input.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * `offset` em janelas de 30 s. Medido no GoTrue v2.195.0 (o do `supabase start`): o Auth aceita as janelas −1, 0 e +1 em relação
 * à HORA DO SERVIDOR NA HORA DE VERIFICAR, recusa ±2 e NÃO recusa o mesmo código repetido. Por isso o único deslocamento
 * frágil é o negativo: calculado no fim de uma janela e verificado depois da virada, o −1 vira −2 no servidor e é recusado
 * (provado: 422 com −1 e 200 com 0 e +1 no mesmo cenário). Use `freshTotp`, que nunca deixa isso acontecer.
 */
export function totpCode(secret: string, offset = 0, now = Date.now()): string {
  const counter = Math.floor(now / 1000 / 30) + offset;
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", base32Decode(secret)).update(buffer).digest();
  const start = hmac[hmac.length - 1]! & 0xf;
  const binary = ((hmac[start]! & 0x7f) << 24) | (hmac[start + 1]! << 16) | (hmac[start + 2]! << 8) | hmac[start + 3]!;
  return String(binary % 1_000_000).padStart(6, "0");
}

export const TOTP_PERIOD_MS = 30_000;
/** Folga mínima na janela atual para o código ainda valer quando o servidor (action, rede, CI lento) o verificar. */
export const TOTP_MIN_REMAINING_MS = 5_000;

/** Quanto esperar para começar uma janela nova: 0 se ainda sobra folga na atual, senão o que falta para a virada. */
export function msToFreshTotpWindow(now = Date.now(), minRemainingMs = TOTP_MIN_REMAINING_MS): number {
  const remaining = TOTP_PERIOD_MS - (now % TOTP_PERIOD_MS);
  return remaining < minRemainingMs ? remaining : 0;
}

/**
 * Código para digitar agora. Se faltam menos de 5 s para a virada da janela, espera a janela nova (é o relógio, não o app: não
 * há estado para esperar); nunca usa deslocamento negativo (o servidor aceita até +1, e 0 e +1 sobrevivem a uma virada).
 */
export async function freshTotp(
  secret: string,
  offset: 0 | 1 = 0,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> } = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
): Promise<string> {
  if (offset !== 0 && offset !== 1) throw new Error(`freshTotp: deslocamento ${offset} não permitido (só 0 ou +1)`);
  const wait = msToFreshTotpWindow(clock.now());
  if (wait > 0) await clock.sleep(wait + 100);
  return totpCode(secret, offset, clock.now());
}
