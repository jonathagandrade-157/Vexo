import { describe, expect, it } from "vitest";

import { evaluateIntegrations, INTEGRATION_SPECS } from "@/features/master/integrations";

const SECRET = "valor-super-secreto-123";

describe("evaluateIntegrations", () => {
  it("sem nenhuma variável: tudo que existe no produto falta configurar; IA e código de barras ainda não existem", () => {
    const list = evaluateIntegrations({});
    for (const spec of INTEGRATION_SPECS) expect(list.find((i) => i.id === spec.id)?.state).toBe("missing");
    expect(list.find((i) => i.id === "catalog-feed")).toMatchObject({ state: "no_credential", missing: [] });
    expect(list.find((i) => i.id === "ai")?.state).toBe("not_built");
    expect(list.find((i) => i.id === "barcode-lookup")?.state).toBe("not_built");
  });

  it("com todas as variáveis de uma integração: configurada e sem nada faltando", () => {
    const list = evaluateIntegrations({ RESEND_API_KEY: SECRET });
    const email = list.find((i) => i.id === "transactional-email");
    expect(email).toMatchObject({ state: "configured", missing: [] });
  });

  it("parcial: falta configurar e lista só os NOMES que faltam", () => {
    const list = evaluateIntegrations({ SHOPEE_PARTNER_ID: "123" });
    expect(list.find((i) => i.id === "shopee")).toMatchObject({ state: "missing", missing: ["SHOPEE_PARTNER_KEY"] });
  });

  it("variável vazia ou só espaços conta como ausente", () => {
    const list = evaluateIntegrations({ RESEND_API_KEY: "   " });
    expect(list.find((i) => i.id === "transactional-email")?.state).toBe("missing");
  });

  it("o resultado nunca carrega o valor, nem um pedaço dele", () => {
    const env: Record<string, string> = {};
    for (const spec of INTEGRATION_SPECS) for (const name of spec.required) env[name] = `${SECRET}-${name}`;
    const json = JSON.stringify(evaluateIntegrations(env));
    expect(json).not.toContain(SECRET);
    expect(json).not.toContain("valor-super");
  });

  it("a checagem da Vercel pode ser imposta pela mesma regra da tela de Domínios", () => {
    const env = { VERCEL_API_TOKEN: "x", VERCEL_PROJECT_ID: "y", VERCEL_TEAM_ID: "z" };
    expect(evaluateIntegrations(env).find((i) => i.id === "vercel-domains")?.state).toBe("configured");
    expect(evaluateIntegrations(env, { "vercel-domains": false }).find((i) => i.id === "vercel-domains")?.state).toBe("missing");
  });
});
