/**
 * JON-222 etapa 8 — situação efetiva do trial. Nada grava 'expired' no
 * banco: trial vencido segue 'active' com ends_at no passado, e o acesso da
 * loja já o trata como encerrado. Indicadores e filtros usam a mesma regra.
 */
import { describe, expect, it } from "vitest";

import { effectiveTrialStatus, expiredTrialFilter } from "@/features/master/trial-status";

const NOW = new Date("2026-12-24T12:00:00Z");

describe("effectiveTrialStatus", () => {
  it("ativo dentro do prazo continua ativo", () => {
    expect(effectiveTrialStatus("active", "2026-12-31T00:00:00Z", NOW)).toBe("active");
  });
  it("ativo com o prazo vencido (ou exatamente no fim) é expirado, como em tenant_access_status", () => {
    expect(effectiveTrialStatus("active", "2026-12-20T00:00:00Z", NOW)).toBe("expired");
    expect(effectiveTrialStatus("active", NOW.toISOString(), NOW)).toBe("expired");
    expect(effectiveTrialStatus("active", null, NOW)).toBe("expired");
  });
  it("expirado e convertido ficam como estão, mesmo com prazo futuro", () => {
    expect(effectiveTrialStatus("expired", "2027-01-31T00:00:00Z", NOW)).toBe("expired");
    expect(effectiveTrialStatus("converted", "2026-12-01T00:00:00Z", NOW)).toBe("converted");
  });
  it("status desconhecido não vira um rótulo inventado", () => {
    expect(effectiveTrialStatus("weird", "2027-01-31T00:00:00Z", NOW)).toBeNull();
  });
});

describe("expiredTrialFilter", () => {
  it("monta o OR do PostgREST com o mesmo corte (lte)", () => {
    expect(expiredTrialFilter(NOW.toISOString())).toBe("status.eq.expired,and(status.eq.active,ends_at.lte.2026-12-24T12:00:00.000Z)");
  });
});

describe("effectiveTrialStatus com assinatura (JON-222 etapa 8)", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  it("assinatura active ou past_due com trial vencido: convertida (tem acesso, como em tenant_access_status)", () => {
    expect(effectiveTrialStatus("active", "2026-12-01T00:00:00Z", now, "active")).toBe("converted");
    expect(effectiveTrialStatus("active", "2026-12-01T00:00:00Z", now, "past_due")).toBe("converted");
    expect(effectiveTrialStatus("expired", null, now, "active")).toBe("converted");
  });
  it("assinatura trialing, suspensa ou cancelada não dá acesso: continua expirado", () => {
    for (const sub of ["trialing", "suspended", "cancelled", null]) expect(effectiveTrialStatus("active", "2026-12-01T00:00:00Z", now, sub)).toBe("expired");
  });
  it("trial em andamento continua em andamento, com ou sem assinatura", () => {
    expect(effectiveTrialStatus("active", "2027-01-10T00:00:00Z", now, "active")).toBe("active");
  });
});
