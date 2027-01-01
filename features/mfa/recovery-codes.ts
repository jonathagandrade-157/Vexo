import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * K2 — códigos de recuperação do 2FA. 10 códigos de 10 caracteres (alfabeto sem 0/O/1/I/L, ~49 bits cada), mostrados
 * UMA vez e guardados só como hash (scrypt com sal próprio por código): nem o banco nem quem lê um backup vê o código.
 * Cada código vale uma vez.
 */
export const RECOVERY_CODE_COUNT = 10;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 31 símbolos
const GROUP = 5;

export interface HashedRecoveryCode {
  salt: string;
  hash: string;
}

/** Sorteio sem viés: descarta bytes acima de 247 (= 31 × 8), o maior múltiplo de 31 que cabe num byte. */
function randomSymbols(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte >= 248) continue;
      out += ALPHABET[byte % ALPHABET.length]!;
      if (out.length === length) break;
    }
  }
  return out;
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: count }, () => {
    const symbols = randomSymbols(GROUP * 2);
    return `${symbols.slice(0, GROUP)}-${symbols.slice(GROUP)}`;
  });
}

/** Aceita minúsculas, espaços e hífen em qualquer lugar; letras parecidas (O, I, L) viram o que o alfabeto tem. */
export function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]+/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
}

export function isRecoveryCodeShape(input: string): boolean {
  return new RegExp(`^[${ALPHABET}]{${GROUP * 2}}$`).test(input.toUpperCase().replace(/[\s-]+/g, ""));
}

const KEY_LENGTH = 32;
const SCRYPT = { N: 16384, r: 8, p: 1 } as const;

export function hashRecoveryCode(code: string): HashedRecoveryCode {
  const salt = randomBytes(16);
  const hash = scryptSync(normalizeRecoveryCode(code), salt, KEY_LENGTH, SCRYPT);
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}

export function verifyRecoveryCode(code: string, stored: HashedRecoveryCode): boolean {
  const expected = Buffer.from(stored.hash, "hex");
  const actual = scryptSync(normalizeRecoveryCode(code), Buffer.from(stored.salt, "hex"), KEY_LENGTH, SCRYPT);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
