import { describe, expect, it } from "vitest";

import { buildMasterListHref, returnHref, safeMasterReturnPath, tenantDetailHref, tenantRowAnchor } from "@/features/master/list-nav";

const ID = "398e7a85-fac2-4bc9-ae1a-c498ea93805f";

describe("navegação das listas do MASTER (JON-197)", () => {
  it("monta a URL só com o que foi escolhido; página 1 não aparece", () => {
    expect(buildMasterListHref("/master/lojas", {})).toBe("/master/lojas");
    expect(buildMasterListHref("/master/lojas", { status: "active", q: "ja loja", page: 1 })).toBe("/master/lojas?status=active&q=ja+loja");
    expect(buildMasterListHref("/master/trials", { trial: "expired", page: 3 })).toBe("/master/trials?trial=expired&page=3");
  });

  it("o detalhe leva a lista de origem e o voltar retorna a ela, na linha da loja", () => {
    const list = buildMasterListHref("/master/trials", { trial: "active", q: "ja" });
    const detail = tenantDetailHref(ID, list);
    expect(detail).toBe(`/master/lojas/${ID}?voltar=%2Fmaster%2Ftrials%3Ftrial%3Dactive%26q%3Dja`);
    const voltar = new URL(detail, "http://x").searchParams.get("voltar")!;
    expect(safeMasterReturnPath(voltar)).toBe(list);
    expect(returnHref(safeMasterReturnPath(voltar), ID)).toBe(`${list}#${tenantRowAnchor(ID)}`);
  });

  it("voltar só aceita as listas do MASTER (sem redirecionamento aberto)", () => {
    for (const bad of [
      undefined,
      "",
      "https://evil.example/master/lojas",
      "//evil.example/master/lojas",
      "/master/lojas/../../painel",
      "/master/planos",
      "/painel",
      "/master/lojas#x",
      "/master/lojas?q=<script>",
      "/master/lojasx",
      "/master/lojas?" + "a".repeat(400),
    ]) {
      expect(safeMasterReturnPath(bad)).toBe("/master/lojas");
    }
    expect(safeMasterReturnPath(["/master/trials?trial=converted", "/painel"])).toBe("/master/trials?trial=converted");
    expect(safeMasterReturnPath("/master/lojas?status=suspended&q=ja%20loja&page=2")).toBe("/master/lojas?status=suspended&q=ja%20loja&page=2");
  });

  it("JON-266 D: plano, assinatura e ordem entram na URL e sobrevivem ao detalhe e ao voltar", () => {
    const list = buildMasterListHref("/master/lojas", { status: "active", plano: ID, assinatura: "past_due", ordem: "mrr", q: "ja", page: 2 });
    expect(list).toBe(`/master/lojas?status=active&plano=${ID}&assinatura=past_due&ordem=mrr&q=ja&page=2`);
    const detail = tenantDetailHref(ID, list);
    const voltar = new URL(detail, "http://x").searchParams.get("voltar")!;
    expect(safeMasterReturnPath(voltar)).toBe(list);
    expect(buildMasterListHref("/master/lojas", {})).toBe("/master/lojas");
  });
});
