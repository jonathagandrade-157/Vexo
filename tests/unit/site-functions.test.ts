import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ALL_FUNCTIONS,
  AVAILABLE_FUNCTIONS,
  FUNCTION_GROUPS,
  HOMOLOGATION_FUNCTIONS,
} from "@/features/marketing/site-functions";

const ROOT = process.cwd();

/** `/painel/estoque/series` → `app/painel/estoque/series/page.tsx`; `/contador` → `app/contador/page.tsx`. */
function pageFileFor(route: string) {
  return join(ROOT, "app", ...route.split("/").filter(Boolean), "page.tsx");
}

describe("o que a página inicial promete (JON-274)", () => {
  it("tem os quatro grupos do trabalho do lojista, na ordem", () => {
    expect(FUNCTION_GROUPS.map((g) => g.id)).toEqual(["vender", "controlar", "saber", "equipe"]);
  });

  it("não repete função", () => {
    const ids = ALL_FUNCTIONS.map((fn) => fn.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(ALL_FUNCTIONS.map((fn) => [fn.id, fn.route] as const))("%s: a rota %s existe no app", (_id, route) => {
    expect(existsSync(pageFileFor(route)), `falta ${pageFileFor(route)}`).toBe(true);
  });

  it.each(ALL_FUNCTIONS.map((fn) => [fn.id, fn.proof] as const))("%s: todo teste citado existe", (_id, proof) => {
    expect(proof.length).toBeGreaterThan(0);
    for (const file of proof) {
      const path = join(ROOT, file);
      expect(existsSync(path), `falta ${file}`).toBe(true);
      expect(statSync(path).size, `${file} está vazio`).toBeGreaterThan(200);
    }
  });

  it("cada frase é curta e termina em ponto", () => {
    for (const fn of ALL_FUNCTIONS) {
      expect(fn.sentence.length, fn.id).toBeLessThanOrEqual(150);
      expect(fn.sentence.endsWith("."), fn.id).toBe(true);
    }
  });

  it("marketplaces, envio de saldo e pagamento online nunca aparecem como disponíveis", () => {
    const homologation = HOMOLOGATION_FUNCTIONS.map((fn) => fn.id);
    expect(homologation).toEqual(expect.arrayContaining(["marketplaces", "envio-saldo", "pagamento-online"]));
    for (const id of ["marketplaces", "envio-saldo", "pagamento-online"]) {
      expect(AVAILABLE_FUNCTIONS.map((fn) => fn.id)).not.toContain(id);
    }
  });

  it("função em homologação diz isso na própria frase", () => {
    for (const fn of HOMOLOGATION_FUNCTIONS) expect(fn.sentence.toLowerCase(), fn.id).toContain("homologação");
  });

  it("nenhuma função promete emissão de nota fiscal nem ERP", () => {
    const text = JSON.stringify(ALL_FUNCTIONS).toLowerCase();
    expect(text).not.toMatch(/\b(?:emiss\w*|emit\w*|nf-?e|nfs-?e|erp)\b|nota fiscal/);
  });

  it("a página não promete nota fiscal emitida, preço fixo nem número inventado", () => {
    const page = readFileSync(join(ROOT, "app/(marketing)/page.tsx"), "utf8");
    // A única menção a nota fiscal é a resposta que diz que a emissão ainda não é prometida.
    const mentions = page.match(/nota fiscal/gi) ?? [];
    expect(mentions).toHaveLength(1);
    expect(page).toContain("Ainda não prometemos a emissão");
    expect(page).not.toMatch(/R\$\s*\d{2,}(?!,\d{2}\b)/); // preço de plano vem do banco, nunca do texto
    expect(page).not.toMatch(/\b\d+\s*(?:mil\s*)?(?:lojas|lojistas|clientes)\b/i); // sem número de clientes
    expect(page).not.toMatch(/depoimento|testemunho|"[^"]{10,}"\s*[—-]\s*[A-Z]/);
  });
});
