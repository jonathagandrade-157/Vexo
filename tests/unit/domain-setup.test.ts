import { describe, expect, it } from "vitest";

import {
  alternateDomain,
  applyVercelVerdict,
  buildExpectedRecords,
  evaluateRecord,
  isApexDomain,
  isLiveForRedirect,
  REDIRECT_STATUS_MAX_AGE_MS,
  shouldPoll,
  normalizeDnsValue,
  pollDelayMs,
  POLL_DELAYS_SECONDS,
  PROVIDER_GUIDES,
  resolveDomainPhase,
  splitZone,
  type ExpectedRecord,
  type PhaseInput,
} from "@/features/settings/domain-setup";

const NOW = new Date("2027-01-01T12:00:00Z");

describe("splitZone / isApexDomain / alternateDomain", () => {
  it("reconhece raiz e subdomínio, inclusive em .com.br", () => {
    expect(splitZone("minhaloja.com.br")).toEqual({ zone: "minhaloja.com.br", sub: null });
    expect(splitZone("www.minhaloja.com.br")).toEqual({ zone: "minhaloja.com.br", sub: "www" });
    expect(splitZone("loja.vendas.minhaloja.com")).toEqual({ zone: "minhaloja.com", sub: "loja.vendas" });
    expect(isApexDomain("minhaloja.com")).toBe(true);
    expect(isApexDomain("www.minhaloja.com")).toBe(false);
  });

  it("a raiz oferece o www e o www oferece a raiz; outro subdomínio não tem par", () => {
    expect(alternateDomain("minhaloja.com.br")).toBe("www.minhaloja.com.br");
    expect(alternateDomain("www.minhaloja.com.br")).toBe("minhaloja.com.br");
    expect(alternateDomain("loja.minhaloja.com.br")).toBeNull();
  });
});

describe("buildExpectedRecords", () => {
  const txt = { fqdn: "_vexo-challenge.minhaloja.com.br", value: "abc123" };

  it("raiz: TXT + A na raiz (obrigatórios) + CNAME do www (opcional), com valores da Vercel", () => {
    const records = buildExpectedRecords({ domain: "minhaloja.com.br", txt, cname: "cname.vercel.test.", ipv4: "203.0.113.10" });
    expect(records.map((r) => [r.key, r.type, r.host, r.value, r.required])).toEqual([
      ["txt", "TXT", "_vexo-challenge", "abc123", true],
      ["main", "A", "@", "203.0.113.10", true],
      ["alt", "CNAME", "www", "cname.vercel.test.", false],
    ]);
  });

  it("www: TXT com o prefixo do subdomínio + CNAME do www + A da raiz (opcional)", () => {
    const records = buildExpectedRecords({
      domain: "www.minhaloja.com.br",
      txt: { fqdn: "_vexo-challenge.www.minhaloja.com.br", value: "abc123" },
      cname: "cname.vercel.test.",
      ipv4: "203.0.113.10",
    });
    expect(records.map((r) => [r.key, r.type, r.host, r.fqdn, r.required])).toEqual([
      ["txt", "TXT", "_vexo-challenge.www", "_vexo-challenge.www.minhaloja.com.br", true],
      ["main", "CNAME", "www", "www.minhaloja.com.br", true],
      ["alt", "A", "@", "minhaloja.com.br", false],
    ]);
  });

  it("sem valor da Vercel (ambiente sem credencial) só sobra o TXT; sem TXT em memória só sobra o apontamento", () => {
    expect(buildExpectedRecords({ domain: "minhaloja.com.br", txt, cname: null, ipv4: null }).map((r) => r.key)).toEqual(["txt"]);
    expect(buildExpectedRecords({ domain: "minhaloja.com.br", txt: null, cname: "c.", ipv4: "1.2.3.4" }).map((r) => r.key)).toEqual(["main", "alt"]);
  });

  it("nunca inventa valor: não existe IP nem CNAME fixo no módulo", () => {
    const records = buildExpectedRecords({ domain: "a.minhaloja.com", txt: null, cname: "x.test", ipv4: "198.51.100.7" });
    expect(records.map((r) => r.value)).toEqual(["x.test"]);
  });
});

describe("evaluateRecord", () => {
  const expected: ExpectedRecord = { key: "main", type: "A", host: "@", fqdn: "x.com", value: "203.0.113.10", required: true, label: "" };

  it("encontrado, aguardando, valor diferente (com o que o DNS devolveu) e consulta que falhou", () => {
    expect(evaluateRecord(expected, { outcome: "ok", values: ["203.0.113.10"] })).toMatchObject({ check: "found" });
    expect(evaluateRecord(expected, { outcome: "empty" })).toMatchObject({ check: "waiting", found: [] });
    expect(evaluateRecord(expected, { outcome: "ok", values: [] })).toMatchObject({ check: "waiting" });
    expect(evaluateRecord(expected, { outcome: "ok", values: ["192.0.2.1", "192.0.2.2"] })).toMatchObject({ check: "different", found: ["192.0.2.1", "192.0.2.2"] });
    expect(evaluateRecord(expected, { outcome: "error" })).toMatchObject({ check: "unknown" });
  });

  it("ignora ponto final, aspas e caixa na comparação", () => {
    const cname: ExpectedRecord = { ...expected, type: "CNAME", value: "Cname.Vercel.Test." };
    expect(evaluateRecord(cname, { outcome: "ok", values: ["cname.vercel.test"] }).check).toBe("found");
    expect(normalizeDnsValue('"AbC"')).toBe("abc");
  });

  it("mostra no máximo 3 valores encontrados", () => {
    expect(evaluateRecord(expected, { outcome: "ok", values: ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4"] }).found).toHaveLength(3);
  });
});

describe("applyVercelVerdict", () => {
  const base = buildExpectedRecords({ domain: "x.com", txt: { fqdn: "_vexo-challenge.x.com", value: "t" }, cname: "c.test", ipv4: "1.2.3.4" }).map((r) => evaluateRecord(r, { outcome: "ok", values: ["9.9.9.9"] }));

  it("quando a Vercel diz que está configurado, o apontamento conta como encontrado, mas o TXT não", () => {
    const merged = applyVercelVerdict(base, true);
    expect(merged.find((r) => r.key === "main")?.check).toBe("found");
    expect(merged.find((r) => r.key === "txt")?.check).toBe("different");
  });

  it("sem veredito ou com erro de configuração nada muda", () => {
    expect(applyVercelVerdict(base, null)).toBe(base);
    expect(applyVercelVerdict(base, false)).toBe(base);
  });
});

describe("resolveDomainPhase", () => {
  const base: PhaseInput = { status: "verifying", vercelStatus: "not_registered", vercelConfigured: true, challengeExpired: false, txt: "waiting", main: "waiting", registeredAt: null, now: NOW };

  it("aguardando DNS enquanto o TXT não aparece", () => {
    expect(resolveDomainPhase(base)).toMatchObject({ phase: "awaiting_dns", action: "none" });
    expect(resolveDomainPhase({ ...base, status: "pending" }).phase).toBe("awaiting_dns");
  });

  it("TXT com valor diferente continua aguardando, mas pede para corrigir", () => {
    expect(resolveDomainPhase({ ...base, txt: "different" })).toMatchObject({ phase: "awaiting_dns", action: "fix_records" });
  });

  it("desafio expirado é erro com ação de gerar de novo", () => {
    expect(resolveDomainPhase({ ...base, challengeExpired: true })).toMatchObject({ phase: "error", action: "regenerate" });
  });

  it("posse confirmada e Vercel ainda não aponta: verificando", () => {
    expect(resolveDomainPhase({ ...base, status: "active", vercelStatus: "registering" }).phase).toBe("verifying");
    expect(resolveDomainPhase({ ...base, status: "active", vercelStatus: "not_registered" }).phase).toBe("verifying");
    expect(resolveDomainPhase({ ...base, status: "active", vercelStatus: "unknown" }).phase).toBe("verifying");
  });

  it("registrado há menos de 10 minutos: emitindo o certificado; depois: no ar", () => {
    const fresh = new Date(NOW.getTime() - 2 * 60 * 1000).toISOString();
    const old = new Date(NOW.getTime() - 11 * 60 * 1000).toISOString();
    expect(resolveDomainPhase({ ...base, status: "active", vercelStatus: "registered", registeredAt: fresh }).phase).toBe("issuing_certificate");
    expect(resolveDomainPhase({ ...base, status: "active", vercelStatus: "registered", registeredAt: old }).phase).toBe("live");
    expect(resolveDomainPhase({ ...base, status: "active", vercelStatus: "registered", registeredAt: null }).phase).toBe("live");
  });

  it("Vercel ainda não vê o apontamento é espera normal (verificando); só valor diferente vira erro", () => {
    const active = { ...base, status: "active" as const, vercelStatus: "configuration_error" as const };
    expect(resolveDomainPhase({ ...active, main: "waiting" }).phase).toBe("verifying");
    expect(resolveDomainPhase({ ...active, main: "unknown" }).phase).toBe("verifying");
    expect(resolveDomainPhase({ ...active, main: "different" })).toMatchObject({ phase: "error", action: "fix_records", title: "O apontamento está com valor diferente" });
    expect(resolveDomainPhase({ ...active, vercelStatus: "certificate_error" })).toMatchObject({ phase: "error", action: "fix_records" });
  });

  it("ambiente sem credencial da Vercel: mensagem honesta, sem erro técnico", () => {
    const view = resolveDomainPhase({ ...base, status: "active", vercelConfigured: false });
    expect(view.phase).toBe("manual");
    expect(view.detail).toBe("A conexão automática está sendo configurada pela equipe; seu domínio fica salvo.");
    expect(`${view.title} ${view.detail}`).not.toMatch(/vercel|token|erro/i);
  });

  it("acompanha sozinho enquanto falta algo (inclusive registro a corrigir) e para no ar, sem credencial ou com registros expirados", () => {
    const view = (phase: string, action = "none") => ({ phase, action, title: "", detail: "" }) as never;
    expect(shouldPoll(view("awaiting_dns"))).toBe(true);
    expect(shouldPoll(view("verifying"))).toBe(true);
    expect(shouldPoll(view("issuing_certificate"))).toBe(true);
    expect(shouldPoll(view("error", "fix_records"))).toBe(true);
    expect(shouldPoll(view("error", "regenerate"))).toBe(false);
    expect(shouldPoll(view("live"))).toBe(false);
    expect(shouldPoll(view("manual"))).toBe(false);
  });
});

describe("pollDelayMs", () => {
  it("começa em 30 s, cresce e soma 10 minutos; depois para", () => {
    expect(pollDelayMs(0)).toBe(30_000);
    expect(pollDelayMs(5)).toBe(60_000);
    expect(POLL_DELAYS_SECONDS.reduce((a, b) => a + b, 0)).toBe(600);
    expect(pollDelayMs(POLL_DELAYS_SECONDS.length)).toBeNull();
    const delays = POLL_DELAYS_SECONDS.map((_, i) => pollDelayMs(i)!);
    expect([...delays].sort((a, b) => a - b)).toEqual(delays);
  });

  it("a escala só encurta o tempo (testes), sem mudar a quantidade de tentativas", () => {
    expect(pollDelayMs(0, 0.01)).toBe(300);
    expect(pollDelayMs(POLL_DELAYS_SECONDS.length, 0.01)).toBeNull();
  });
});

describe("PROVIDER_GUIDES", () => {
  it("cobre Registro.br, Hostinger, GoDaddy, Locaweb, Cloudflare e Outro, com 3 a 5 passos só de texto", () => {
    expect(PROVIDER_GUIDES.map((g) => g.label)).toEqual(["Registro.br", "Hostinger", "GoDaddy", "Locaweb", "Cloudflare", "Outro"]);
    for (const guide of PROVIDER_GUIDES) {
      expect(guide.steps.length).toBeGreaterThanOrEqual(3);
      expect(guide.steps.length).toBeLessThanOrEqual(5);
      expect(JSON.stringify(guide)).not.toMatch(/https?:\/\/|<img|\.png|\.jpg/i);
    }
  });

  it("o guia da Cloudflare avisa da nuvem cinza (somente DNS)", () => {
    const cloudflare = PROVIDER_GUIDES.find((g) => g.id === "cloudflare")!;
    expect(`${cloudflare.note} ${cloudflare.steps.join(" ")}`).toMatch(/nuvem cinza \(somente DNS\)/);
  });
});

describe("isLiveForRedirect (endereço da Only Seller → domínio próprio)", () => {
  const minutes = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();
  const base = { vercel_domain_status: "registered", vercel_registered_at: minutes(30), vercel_last_checked_at: minutes(5) };

  it("só redireciona com o domínio ligado, com certificado já emitido e estado conferido recentemente", () => {
    expect(isLiveForRedirect(base, NOW)).toBe(true);
  });

  it("não redireciona antes de terminar a emissão do certificado", () => {
    expect(isLiveForRedirect({ ...base, vercel_registered_at: minutes(3) }, NOW)).toBe(false);
  });

  it("não redireciona com estado que não seja 'registered' ou sem datas", () => {
    for (const status of ["not_registered", "registering", "configuration_error", "certificate_error", "unknown"]) {
      expect(isLiveForRedirect({ ...base, vercel_domain_status: status }, NOW)).toBe(false);
    }
    expect(isLiveForRedirect({ ...base, vercel_registered_at: null }, NOW)).toBe(false);
    expect(isLiveForRedirect({ ...base, vercel_last_checked_at: null }, NOW)).toBe(false);
  });

  it("estado velho demais não redireciona (na dúvida a loja segue no endereço de sempre)", () => {
    const stale = new Date(NOW.getTime() - REDIRECT_STATUS_MAX_AGE_MS - 60_000).toISOString();
    expect(isLiveForRedirect({ ...base, vercel_last_checked_at: stale }, NOW)).toBe(false);
  });
});
