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

/** `offset` em janelas de 30 s: o Auth aceita ±1 e não deixa repetir o mesmo código, então cada login usa um deslocamento novo. */
export function totpCode(secret: string, offset = 0, now = Date.now()): string {
  const counter = Math.floor(now / 1000 / 30) + offset;
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", base32Decode(secret)).update(buffer).digest();
  const start = hmac[hmac.length - 1]! & 0xf;
  const binary = ((hmac[start]! & 0x7f) << 24) | (hmac[start + 1]! << 16) | (hmac[start + 2]! << 8) | hmac[start + 3]!;
  return String(binary % 1_000_000).padStart(6, "0");
}
