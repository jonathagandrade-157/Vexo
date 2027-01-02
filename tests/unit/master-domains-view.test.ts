import { describe, expect, it } from "vitest";

import { masterDomainState, MASTER_DOMAIN_FILTERS } from "@/features/master/domains-view";

const NOW = new Date("2027-01-01T12:00:00Z");
const base = { status: "active" as const, vercelStatus: null as string | null, vercelRegisteredAt: null as string | null };
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe("masterDomainState", () => {
  it("antes da posse: aguardando DNS e verificando posse", () => {
    expect(masterDomainState({ ...base, status: "pending" }, NOW).key).toBe("awaiting_dns");
    expect(masterDomainState({ ...base, status: "verifying" }, NOW)).toMatchObject({ key: "verifying_ownership", tone: "warning" });
  });

  it("ativo sem estado na Vercel: não conectado", () => {
    expect(masterDomainState(base, NOW)).toMatchObject({ key: "not_connected", label: "Não conectado à Vercel" });
    expect(masterDomainState({ ...base, vercelStatus: "not_registered" }, NOW).key).toBe("not_connected");
  });

  it("registrado: emitindo certificado por 10 minutos, depois no ar", () => {
    expect(masterDomainState({ ...base, vercelStatus: "registered", vercelRegisteredAt: ago(9) }, NOW).key).toBe("issuing_certificate");
    expect(masterDomainState({ ...base, vercelStatus: "registered", vercelRegisteredAt: ago(11) }, NOW)).toMatchObject({ key: "live", tone: "success" });
    expect(masterDomainState({ ...base, vercelStatus: "registered", vercelRegisteredAt: null }, NOW).key).toBe("live");
  });

  it("apontamento pendente, erros e resposta desconhecida da Vercel", () => {
    expect(masterDomainState({ ...base, vercelStatus: "registering" }, NOW).key).toBe("awaiting_pointing");
    expect(masterDomainState({ ...base, vercelStatus: "configuration_error" }, NOW)).toMatchObject({ key: "error", tone: "critical" });
    expect(masterDomainState({ ...base, vercelStatus: "certificate_error" }, NOW).label).toBe("Erro no certificado");
    expect(masterDomainState({ ...base, vercelStatus: "unknown" }, NOW).key).toBe("unknown");
  });

  it("todo estado possível tem filtro, e nenhuma razão cita detalhe técnico da Vercel", () => {
    const keys = new Set(
      [
        { ...base, status: "pending" as const },
        { ...base, status: "verifying" as const },
        base,
        { ...base, vercelStatus: "registering" },
        { ...base, vercelStatus: "registered", vercelRegisteredAt: ago(1) },
        { ...base, vercelStatus: "registered", vercelRegisteredAt: ago(60) },
        { ...base, vercelStatus: "configuration_error" },
        { ...base, vercelStatus: "unknown" },
      ].map((row) => masterDomainState(row, NOW).key),
    );
    expect([...keys].sort()).toEqual([...MASTER_DOMAIN_FILTERS].sort());
  });
});
