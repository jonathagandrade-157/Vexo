import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Rascunhos de SQL da janela (docs/drafts/*) só podem ser aplicados no banco descartável do supabase-http (banco novo,
 * todas as migrations), e só quando o job pede com `E2E_APPLY_SQL_DRAFTS=1`. A réplica de homologação (rollout-replica e
 * a volta) precisa ser "produção + as migrations da janela", sem tabela que a janela não leva.
 */
const RUNNER = "tests/e2e/run-local-supabase-e2e.mjs";
const HOMOLOGATION_FILES = [".github/workflows/homologation.yml", ".github/actions/rollout-replica-setup/action.yml"];
const CI = ".github/workflows/ci.yml";

export function draftViolations(files: { homologation: Record<string, string>; runner: string; ci: string }): string[] {
  const found: string[] = [];
  for (const [name, text] of Object.entries(files.homologation)) {
    if (/E2E_APPLY_SQL_DRAFTS/.test(text)) found.push(`${name}: liga E2E_APPLY_SQL_DRAFTS (a réplica de homologação não pode ter rascunho)`);
    if (/docs\/drafts/.test(text)) found.push(`${name}: referencia docs/drafts`);
  }
  // O runner só lê o rascunho dentro da condição explícita.
  const readsDraft = [...files.runner.matchAll(/readFileSync\(/g)].length;
  const guarded = [...files.runner.matchAll(/process\.env\.E2E_APPLY_SQL_DRAFTS === "1"\)\s*for \(const draft of E2E_SQL_DRAFTS\)[^\n]*readFileSync\(/g)].length;
  if (readsDraft !== 1 || guarded !== 1) found.push(`${RUNNER}: a leitura do rascunho precisa estar sob E2E_APPLY_SQL_DRAFTS === "1" (achadas ${readsDraft} leituras, ${guarded} sob a condição)`);
  // No ci.yml, a variável aparece uma vez, dentro do job supabase-http-shard.
  const uses = [...files.ci.matchAll(/E2E_APPLY_SQL_DRAFTS/g)].length;
  const job = files.ci.match(/\n  supabase-http-shard:[\s\S]*?(?=\n  [a-z][\w-]*:\n|$)/)?.[0] ?? "";
  if (uses !== 1 || !/E2E_APPLY_SQL_DRAFTS: "1"/.test(job)) found.push(`${CI}: E2E_APPLY_SQL_DRAFTS deve aparecer uma vez, só no job supabase-http-shard`);
  return found;
}

const load = () => ({
  homologation: Object.fromEntries(HOMOLOGATION_FILES.map((f) => [f, readFileSync(f, "utf8")])),
  runner: readFileSync(RUNNER, "utf8"),
  ci: readFileSync(CI, "utf8"),
});

describe("rascunhos de SQL da janela no e2e", () => {
  it("só o supabase-http (banco novo) aplica; o homologation e a volta não", () => {
    expect(draftViolations(load())).toEqual([]);
  });
  it("a guarda pega: variável ligada no homologation, rascunho citado na réplica, leitura fora da condição, variável em outro job", () => {
    const base = load();
    const on = { ...base, homologation: { ...base.homologation, [HOMOLOGATION_FILES[0]!]: "env:\n  E2E_APPLY_SQL_DRAFTS: '1'" } };
    expect(draftViolations(on).join("\n")).toMatch(/homologation.yml: liga/);
    const ref = { ...base, homologation: { ...base.homologation, [HOMOLOGATION_FILES[1]!]: "run: psql -f docs/drafts/x.sql" } };
    expect(draftViolations(ref).join("\n")).toMatch(/referencia docs\/drafts/);
    const always = { ...base, runner: base.runner.replace('if (process.env.E2E_APPLY_SQL_DRAFTS === "1") for', "for") };
    expect(draftViolations(always).join("\n")).toMatch(/precisa estar sob/);
    const moved = { ...base, ci: base.ci.replace('E2E_APPLY_SQL_DRAFTS: "1"', "OTHER: 1") + "\n  other:\n    env:\n      E2E_APPLY_SQL_DRAFTS: \"1\"\n" };
    expect(draftViolations(moved).join("\n")).toMatch(/só no job supabase-http-shard/);
  });
});
