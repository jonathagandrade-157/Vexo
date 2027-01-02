import { describe, expect, it } from "vitest";

import { freshTotp, msToFreshTotpWindow, TOTP_MIN_REMAINING_MS, TOTP_PERIOD_MS, totpCode } from "../e2e/mfa-totp";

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

/**
 * JON-266/CEO — mfa-2fa.spec.ts:223 falhava quando a execução cruzava a virada dos 30 s: o GoTrue aceita as janelas −1, 0 e +1
 * em relação ao relógio DELE na hora de verificar, então um código calculado com −1 no fim da janela vira −2 e é recusado.
 */
describe("freshTotp: código que sobrevive à virada da janela", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  const at = (secondsIntoWindow: number) => 1_000_000 * TOTP_PERIOD_MS + secondsIntoWindow * 1000;

  it("com folga suficiente não espera", () => {
    expect(msToFreshTotpWindow(at(0))).toBe(0);
    expect(msToFreshTotpWindow(at(10))).toBe(0);
    expect(msToFreshTotpWindow(at(24.9))).toBe(0);
  });

  it("nos últimos 5 s espera exatamente o que falta para a virada", () => {
    expect(msToFreshTotpWindow(at(25.1))).toBe(4_900);
    expect(msToFreshTotpWindow(at(29))).toBe(1_000);
    expect(msToFreshTotpWindow(at(29.999))).toBe(1);
  });

  it("a borda de 5 s ainda conta como folga (não espera à toa)", () => {
    expect(msToFreshTotpWindow(at(25))).toBe(0);
    expect(TOTP_MIN_REMAINING_MS).toBe(5_000);
  });

  it("depois de esperar, o código é o da janela nova, que ainda tem quase 30 s", () => {
    const now = at(28);
    const waited = now + msToFreshTotpWindow(now) + 100;
    expect(Math.floor(waited / TOTP_PERIOD_MS)).toBe(Math.floor(now / TOTP_PERIOD_MS) + 1);
    expect(msToFreshTotpWindow(waited)).toBe(0);
  });

  it("recusa deslocamento negativo ou maior que +1 (o −1 é o que vira −2 na virada)", async () => {
    await expect(freshTotp(secret, -1 as unknown as 0)).rejects.toThrow(/não permitido/);
    await expect(freshTotp(secret, 2 as unknown as 0)).rejects.toThrow(/não permitido/);
  });

  it("perto da virada dorme até a janela nova e calcula o código dela; com folga, não dorme", async () => {
    let t = at(28);
    const slept: number[] = [];
    const clock = { now: () => t, sleep: async (ms: number) => { slept.push(ms); t += ms; } };
    const code = await freshTotp(secret, 0, clock);
    expect(slept).toEqual([2_100]);
    expect(code).toBe(totpCode(secret, 0, at(30.1)));
    expect(code).not.toBe(totpCode(secret, 0, at(28)));

    t = at(10);
    slept.length = 0;
    expect(await freshTotp(secret, 1, clock)).toBe(totpCode(secret, 1, at(10)));
    expect(slept).toEqual([]);
  });

  it("devolve 6 dígitos para 0 e +1", async () => {
    for (const offset of [0, 1] as const) expect(await freshTotp(secret, offset)).toMatch(/^\d{6}$/);
  });
});
