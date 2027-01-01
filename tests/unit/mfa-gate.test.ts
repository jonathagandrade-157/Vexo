import { describe, expect, it } from "vitest";

import { decideMfaGate, type MfaGateInput } from "@/features/mfa/gate";

const base: MfaGateInput = { audience: "master", currentLevel: "aal1", hasVerifiedFactor: false, masterRequired: true, available: true };

describe("portão do 2FA", () => {
  it("com fator verificado, só aal2 passa (master e lojista)", () => {
    for (const audience of ["master", "merchant"] as const) {
      expect(decideMfaGate({ ...base, audience, hasVerifiedFactor: true, currentLevel: "aal1" })).toBe("verify");
      expect(decideMfaGate({ ...base, audience, hasVerifiedFactor: true, currentLevel: null })).toBe("verify");
      expect(decideMfaGate({ ...base, audience, hasVerifiedFactor: true, currentLevel: "aal2" })).toBe("ok");
    }
  });
  it("master sem fator: ativar quando é exigido e disponível; com aviso quando não é exigido ou o recurso não está pronto", () => {
    expect(decideMfaGate(base)).toBe("enroll");
    expect(decideMfaGate({ ...base, masterRequired: false })).toBe("degraded");
    expect(decideMfaGate({ ...base, available: false })).toBe("degraded");
  });
  it("lojista sem fator: opcional, segue", () => {
    expect(decideMfaGate({ ...base, audience: "merchant" })).toBe("ok");
    expect(decideMfaGate({ ...base, audience: "merchant", masterRequired: false, available: false })).toBe("ok");
  });
});
