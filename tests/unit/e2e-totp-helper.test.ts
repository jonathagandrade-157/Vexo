import { describe, expect, it } from "vitest";

import { totpCode } from "../e2e/mfa-totp";

describe("TOTP do e2e (RFC 6238, vetores oficiais)", () => {
  // Segredo "12345678901234567890" em base32; os vetores do RFC trazem 8 dígitos, aqui os 6 finais.
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("t=%i dá %s", (seconds, expected) => {
    expect(totpCode(secret, 0, seconds * 1000)).toBe(expected);
  });
  it("deslocamento de janela muda o código", () => {
    expect(totpCode(secret, 1, 59_000)).not.toBe(totpCode(secret, 0, 59_000));
  });
});
