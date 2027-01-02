import { describe, expect, it } from "vitest";

// @ts-expect-error Operational Node entrypoint deliberately uses .mjs.
import { redact, safeTail, startWithRetry, TAIL_LINES } from "../../scripts/operations/supabase-start.mjs";

// Tudo sintético: nenhuma destas strings é credencial de verdade.
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const syntheticJwt = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role: "anon" })}.sintetico`;
const publishable = "sb_publishable_sintetico0123456789";
const secretKey = "sb_secret_sintetico0123456789";

describe("redact (filtro do diagnóstico)", () => {
  it.each([
    ["key", "anon key: valor-qualquer"],
    ["secret", "JWT secret: valor-qualquer"],
    ["jwt", "Jwt settings carregadas"],
    ["token", "Access Token pronto"],
    ["password", "DB password definida"],
  ])("omite a linha inteira que cita %s, em qualquer caixa", (_palavra, linha) => {
    expect(redact(linha)).toBe("[linha omitida: pode conter credencial]");
    expect(redact(linha.toUpperCase())).toBe("[linha omitida: pode conter credencial]");
  });

  it("mascara JWT, chaves sb_ e senha em URL mesmo em linhas sem palavra-chave", () => {
    const text = [
      `cabeçalho ${syntheticJwt} fim`,
      `valor ${publishable} fim`,
      "conexão postgresql://postgres:abc123@127.0.0.1:54322/postgres",
    ].join("\n");
    const out = redact(text);
    expect(out).not.toContain("eyJ");
    expect(out).not.toContain("sintetico");
    expect(out).not.toContain("abc123");
    expect(out).toContain("[jwt]");
    expect(out).toContain("[chave]");
    expect(out).toContain("postgresql://postgres:[senha]@127.0.0.1:54322/postgres");
  });

  it("uma chave sb_secret_ derruba a linha inteira, mesmo sem outra palavra-chave", () => {
    expect(redact(`valor ${secretKey} fim`)).toBe("[linha omitida: pode conter credencial]");
  });

  it("deixa passar o que é só diagnóstico", () => {
    const text = "supabase_db_Vexo\tUp 5 seconds (unhealthy)\tpublic.ecr.aws/supabase/postgres:17";
    expect(redact(text)).toBe(text);
  });

  it("trata linhas de progresso com retorno de carro e não lança com entrada vazia", () => {
    expect(redact("a 10%\rb 20%\rchave: x")).toBe("a 10%\nb 20%\n[linha omitida: pode conter credencial]");
    expect(redact(undefined)).toBe("");
  });
});

describe("safeTail", () => {
  it("devolve só as últimas 30 linhas não vazias, já filtradas", () => {
    const lines = Array.from({ length: 50 }, (_, i) => `linha ${i + 1}`);
    lines.splice(45, 0, `service_role key: ${syntheticJwt}`, "");
    const out = safeTail(lines.join("\n")).split("\n");
    expect(out).toHaveLength(TAIL_LINES);
    expect(out.at(-1)).toBe("linha 50");
    expect(out).not.toContain("linha 20");
    expect(out.join("\n")).not.toContain("eyJ");
    expect(out).toContain("[linha omitida: pode conter credencial]");
  });
});

function fakeDeps(outcomes: Array<{ ok: boolean; log?: string }>) {
  const calls: Array<{ kind: string; args: string[] }> = [];
  const printed: string[] = [];
  let index = 0;
  return {
    calls,
    printed,
    deps: {
      start(args: string[]) {
        calls.push({ kind: "start", args });
        const outcome = outcomes[Math.min(index, outcomes.length - 1)] ?? { ok: false };
        index += 1;
        return { ok: outcome.ok, log: outcome.log ?? "" };
      },
      stop(args: string[]) {
        calls.push({ kind: "stop", args });
        return true;
      },
      dockerPs: () => `supabase_db_Vexo\tExited (1)\tpostgres\nsupabase_auth_Vexo\tUp 2 seconds\tgotrue token=${syntheticJwt}`,
      print: (line: string) => printed.push(line),
    },
  };
}

describe("startWithRetry", () => {
  const base = { label: "teste", startArgs: ["--exclude", "studio"], workdir: undefined, keepData: false };

  it("sobe de primeira: não derruba nada, não imprime diagnóstico", () => {
    const { deps, calls, printed } = fakeDeps([{ ok: true, log: `anon key: ${syntheticJwt}` }]);
    expect(startWithRetry(base, deps)).toBe(0);
    expect(calls.map((c) => c.kind)).toEqual(["start"]);
    expect(printed.join("\n")).not.toContain("eyJ");
    expect(printed.join("\n")).not.toContain("Diagnóstico");
  });

  it("falha uma vez: imprime diagnóstico filtrado, faz stop --no-backup e sobe na segunda", () => {
    const { deps, calls, printed } = fakeDeps([{ ok: false, log: `container unhealthy\nservice key ${syntheticJwt}` }, { ok: true }]);
    expect(startWithRetry(base, deps)).toBe(0);
    expect(calls).toEqual([
      { kind: "start", args: ["--exclude", "studio"] },
      { kind: "stop", args: ["--no-backup"] },
      { kind: "start", args: ["--exclude", "studio"] },
    ]);
    const text = printed.join("\n");
    expect(text).toContain("docker ps -a:");
    expect(text).toContain("supabase_db_Vexo\tExited (1)");
    expect(text).toContain("container unhealthy");
    expect(text).not.toContain("eyJ");
    expect(text).not.toContain(syntheticJwt);
  });

  it("falha duas vezes: código 1, só uma nova tentativa, diagnóstico das duas", () => {
    const { deps, calls, printed } = fakeDeps([{ ok: false, log: "erro A" }, { ok: false, log: "erro B" }]);
    expect(startWithRetry(base, deps)).toBe(1);
    expect(calls.filter((c) => c.kind === "start")).toHaveLength(2);
    expect(calls.filter((c) => c.kind === "stop")).toHaveLength(1);
    const text = printed.join("\n");
    expect(text).toContain("erro A");
    expect(text).toContain("erro B");
    expect(text).toContain("::error::");
  });

  it("--keep-data: o stop da nova tentativa NÃO apaga o volume (volta reinicia sobre o banco migrado)", () => {
    const { deps, calls } = fakeDeps([{ ok: false }, { ok: true }]);
    expect(startWithRetry({ ...base, keepData: true }, deps)).toBe(0);
    expect(calls.find((c) => c.kind === "stop")?.args).toEqual([]);
  });

  it("--workdir vai para o start e para o stop", () => {
    const { deps, calls } = fakeDeps([{ ok: false }, { ok: true }]);
    startWithRetry({ ...base, workdir: "/tmp/alvo" }, deps);
    expect(calls.map((c) => c.args)).toEqual([
      ["--workdir", "/tmp/alvo", "--exclude", "studio"],
      ["--workdir", "/tmp/alvo", "--no-backup"],
      ["--workdir", "/tmp/alvo", "--exclude", "studio"],
    ]);
  });
});
