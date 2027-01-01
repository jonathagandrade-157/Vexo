import { describe, expect, it } from "vitest";

import { generateRecoveryCodes, hashRecoveryCode, isRecoveryCodeShape, normalizeRecoveryCode, RECOVERY_CODE_COUNT, verifyRecoveryCode } from "@/features/mfa/recovery-codes";

describe("códigos de recuperação do 2FA", () => {
  it("gera 10 códigos únicos no formato XXXXX-XXXXX, sem símbolos ambíguos", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) {
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
      expect(isRecoveryCodeShape(code)).toBe(true);
    }
  });
  it("o hash não guarda o código, varia por sal e confere só o código certo", () => {
    const [code, other] = generateRecoveryCodes(2) as [string, string];
    const a = hashRecoveryCode(code);
    const b = hashRecoveryCode(code);
    expect(a.hash).not.toBe(b.hash);
    expect(a.salt).not.toBe(b.salt);
    expect(JSON.stringify(a)).not.toContain(normalizeRecoveryCode(code));
    expect(verifyRecoveryCode(code, a)).toBe(true);
    expect(verifyRecoveryCode(other, a)).toBe(false);
  });
  it("aceita minúsculas, espaços e sem hífen; letras parecidas viram as do alfabeto", () => {
    const code = "ABCDE-FGHJK";
    const stored = hashRecoveryCode(code);
    for (const typed of ["abcde-fghjk", " ABCDE FGHJK ", "abcdefghjk", "ABCDE–FGHJK".replace("–", "-")]) expect(verifyRecoveryCode(typed, stored), typed).toBe(true);
    expect(normalizeRecoveryCode("oil-OIL")).toBe("011011");
    expect(verifyRecoveryCode("ABCDE-FGHJ", stored)).toBe(false);
  });
  it("recusa o que não tem o formato", () => {
    for (const text of ["", "123", "ABCDE-FGHJ", "ABCDE-FGHJK1", "!!!!!-!!!!!"]) expect(isRecoveryCodeShape(text), text).toBe(false);
  });
});
