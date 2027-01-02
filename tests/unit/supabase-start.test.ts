import { createServer } from "node:net";
import { describe, expect, it } from "vitest";

import {
  isPortBusy,
  portsFromConfig,
  projectIdFromConfig,
  redact,
  safeTail,
  stackContainerNames,
  startWithRetry,
  TAIL_LINES,
  waitForPortsFree,
  // @ts-expect-error Operational Node entrypoint deliberately uses .mjs.
} from "../../scripts/operations/supabase-start.mjs";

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

type PortScript = Array<{ free: boolean; busy?: number[] }>;

function fakeDeps(outcomes: Array<{ ok: boolean; log?: string }>, options: { ports?: number[]; projectId?: string | null; waits?: PortScript } = {}) {
  const calls: Array<{ kind: string; args: unknown[] }> = [];
  const printed: string[] = [];
  let index = 0;
  let waitIndex = 0;
  const waits = options.waits ?? [];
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
      stackInfo: (workdir: string | undefined) => {
        calls.push({ kind: "stackInfo", args: [workdir] });
        return { ports: options.ports ?? [], projectId: options.projectId === undefined ? "Vexo" : options.projectId };
      },
      async waitPortsFree(ports: number[], timeoutMs: number) {
        calls.push({ kind: "wait", args: [ports, timeoutMs] });
        const step = waits[Math.min(waitIndex, waits.length - 1)] ?? { free: true };
        waitIndex += 1;
        return { free: step.free, busy: step.busy ?? [] };
      },
      removeStackContainers(projectId: string) {
        calls.push({ kind: "remove", args: [projectId] });
        return [`supabase_db_${projectId}`, `supabase_auth_${projectId}`];
      },
      print: (line: string) => printed.push(line),
    },
  };
}

describe("startWithRetry", () => {
  const base = { label: "teste", startArgs: ["--exclude", "studio"], workdir: undefined, keepData: false };

  it("sobe de primeira: não derruba nada, não espera porta, não imprime diagnóstico", async () => {
    const { deps, calls, printed } = fakeDeps([{ ok: true, log: `anon key: ${syntheticJwt}` }], { ports: [54322] });
    expect(await startWithRetry(base, deps)).toBe(0);
    expect(calls.map((c) => c.kind)).toEqual(["start"]);
    expect(printed.join("\n")).not.toContain("eyJ");
    expect(printed.join("\n")).not.toContain("Diagnóstico");
  });

  it("falha uma vez: imprime diagnóstico filtrado, faz stop --no-backup e sobe na segunda", async () => {
    const { deps, calls, printed } = fakeDeps([{ ok: false, log: `container unhealthy\nservice key ${syntheticJwt}` }, { ok: true }]);
    expect(await startWithRetry(base, deps)).toBe(0);
    expect(calls.filter((c) => c.kind !== "stackInfo")).toEqual([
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

  it("falha duas vezes: código 1, só uma nova tentativa, diagnóstico das duas", async () => {
    const { deps, calls, printed } = fakeDeps([{ ok: false, log: "erro A" }, { ok: false, log: "erro B" }]);
    expect(await startWithRetry(base, deps)).toBe(1);
    expect(calls.filter((c) => c.kind === "start")).toHaveLength(2);
    expect(calls.filter((c) => c.kind === "stop")).toHaveLength(1);
    const text = printed.join("\n");
    expect(text).toContain("erro A");
    expect(text).toContain("erro B");
    expect(text).toContain("::error::");
  });

  it("--keep-data: o stop da nova tentativa NÃO apaga o volume (volta reinicia sobre o banco migrado)", async () => {
    const { deps, calls } = fakeDeps([{ ok: false }, { ok: true }]);
    expect(await startWithRetry({ ...base, keepData: true }, deps)).toBe(0);
    expect(calls.find((c) => c.kind === "stop")?.args).toEqual([]);
  });

  it("--workdir vai para o start, para o stop e para a leitura das portas", async () => {
    const { deps, calls } = fakeDeps([{ ok: false }, { ok: true }]);
    await startWithRetry({ ...base, workdir: "/tmp/alvo" }, deps);
    expect(calls.filter((c) => c.kind !== "stackInfo").map((c) => c.args)).toEqual([
      ["--workdir", "/tmp/alvo", "--exclude", "studio"],
      ["--workdir", "/tmp/alvo", "--no-backup"],
      ["--workdir", "/tmp/alvo", "--exclude", "studio"],
    ]);
    expect(calls.find((c) => c.kind === "stackInfo")?.args).toEqual(["/tmp/alvo"]);
  });

  it("porta presa e depois liberada: espera depois do stop, NÃO remove contêiner e só então sobe de novo", async () => {
    const { deps, calls, printed } = fakeDeps([{ ok: false, log: "driver failed programming external connectivity 0.0.0.0:54322" }, { ok: true }], {
      ports: [54321, 54322],
      waits: [{ free: true }],
    });
    expect(await startWithRetry(base, deps)).toBe(0);
    const order = calls.filter((c) => c.kind !== "stackInfo").map((c) => c.kind);
    expect(order).toEqual(["start", "stop", "wait", "start"]);
    expect(calls.find((c) => c.kind === "wait")?.args).toEqual([[54321, 54322], 60_000]);
    expect(printed.join("\n")).toContain("Portas da pilha livres (54321, 54322)");
  });

  it("porta presa por mais de 60 s: remove SÓ os contêineres do projeto, espera de novo e sobe", async () => {
    const { deps, calls, printed } = fakeDeps([{ ok: false }, { ok: true }], {
      ports: [54322],
      projectId: "Vexo",
      waits: [
        { free: false, busy: [54322] },
        { free: true },
      ],
    });
    expect(await startWithRetry(base, deps)).toBe(0);
    expect(calls.filter((c) => c.kind !== "stackInfo").map((c) => c.kind)).toEqual(["start", "stop", "wait", "remove", "wait", "start"]);
    expect(calls.find((c) => c.kind === "remove")?.args).toEqual(["Vexo"]);
    expect(calls.filter((c) => c.kind === "wait").map((c) => c.args[1])).toEqual([60_000, 15_000]);
    const text = printed.join("\n");
    expect(text).toContain("Portas ainda presas depois de 60 s: 54322");
    expect(text).toContain("Contêineres removidos: supabase_db_Vexo, supabase_auth_Vexo.");
    expect(text).toContain("Portas livres depois da remoção.");
  });

  it("porta presa até o fim: a 2ª tentativa acontece, falha e o código é 1", async () => {
    const { deps, calls, printed } = fakeDeps([{ ok: false, log: "erro A" }, { ok: false, log: "0.0.0.0:54322 ainda presa" }], {
      ports: [54322],
      waits: [{ free: false, busy: [54322] }],
    });
    expect(await startWithRetry(base, deps)).toBe(1);
    expect(calls.filter((c) => c.kind === "remove")).toHaveLength(1);
    expect(calls.filter((c) => c.kind === "start")).toHaveLength(2);
    const text = printed.join("\n");
    expect(text).toContain("Portas seguem presas (54322); a segunda tentativa vai mesmo assim.");
    expect(text).toContain("::error::");
  });

  it("sem project_id legível não remove nada (nunca adivinha o nome de contêiner)", async () => {
    const { deps, calls, printed } = fakeDeps([{ ok: false }, { ok: true }], { ports: [54322], projectId: null, waits: [{ free: false, busy: [54322] }] });
    expect(await startWithRetry(base, deps)).toBe(0);
    expect(calls.filter((c) => c.kind === "remove")).toHaveLength(0);
    expect(printed.join("\n")).toContain("Nenhum contêiner desta pilha para remover.");
  });

  it("sem portas no config: não espera nada", async () => {
    const { deps, calls } = fakeDeps([{ ok: false }, { ok: true }], { ports: [] });
    expect(await startWithRetry(base, deps)).toBe(0);
    expect(calls.filter((c) => c.kind === "wait")).toHaveLength(0);
  });
});

describe("portsFromConfig / projectIdFromConfig", () => {
  const toml = [
    'project_id = "Vexo"',
    "[api]",
    "enabled = true",
    "port = 54321",
    "[db]",
    "port = 54322",
    "shadow_port = 54320",
    "[db.pooler]",
    "enabled = false",
    "port = 54329",
    "[studio]",
    "enabled = true # painel",
    "port = 54323",
    "[inbucket]",
    "port = 54324",
    "smtp_port = 54325",
    "pop3_port = 54326",
    "[auth]",
    'site_url = "http://127.0.0.1:3000"',
    "port = notanumber",
  ].join("\n");

  it("junta port, smtp_port e pop3_port das seções ligadas e ignora seção desligada e shadow_port", () => {
    expect(portsFromConfig(toml)).toEqual([54321, 54322, 54323, 54324, 54325, 54326]);
  });

  it("lê o project_id e tolera entrada vazia", () => {
    expect(projectIdFromConfig(toml)).toBe("Vexo");
    expect(projectIdFromConfig("")).toBeNull();
    expect(portsFromConfig(undefined)).toEqual([]);
  });
});

describe("stackContainerNames (só a pilha deste projeto)", () => {
  const listed = ["supabase_db_Vexo", "supabase_edge_runtime_Vexo", "supabase_db_Outro", "meu_app", "xsupabase_db_Vexo", "supabase_db_Vexo2", "registry"].join("\n");

  it("devolve apenas supabase_*_<project_id>", () => {
    expect(stackContainerNames(listed, "Vexo")).toEqual(["supabase_db_Vexo", "supabase_edge_runtime_Vexo"]);
  });

  it("não devolve nada sem project_id ou com project_id estranho", () => {
    expect(stackContainerNames(listed, null)).toEqual([]);
    expect(stackContainerNames(listed, "")).toEqual([]);
    expect(stackContainerNames(listed, ".*")).toEqual([]);
    expect(stackContainerNames(listed, "a b")).toEqual([]);
  });
});

describe("waitForPortsFree", () => {
  it("volta livre assim que a porta solta, sem esperar o prazo", async () => {
    let clock = 0;
    const sequence = [[true, true], [true, false], [false, false]];
    let round = 0;
    const result = await waitForPortsFree({
      ports: [1, 2],
      timeoutMs: 60_000,
      isBusy: async (port: number) => sequence[Math.min(round, sequence.length - 1)]![port - 1]!,
      sleep: async (ms: number) => {
        round += 1;
        clock += ms;
      },
      now: () => clock,
    });
    expect(result).toEqual({ free: true, busy: [] });
    expect(clock).toBe(2_000);
  });

  it("porta que não solta: devolve não livre no prazo, com as portas presas", async () => {
    let clock = 0;
    const result = await waitForPortsFree({
      ports: [54322, 54321],
      timeoutMs: 5_000,
      isBusy: async (port: number) => port === 54322,
      sleep: async (ms: number) => {
        clock += ms;
      },
      now: () => clock,
    });
    expect(result).toEqual({ free: false, busy: [54322] });
    expect(clock).toBe(5_000);
  });

  it("isPortBusy com um soquete de verdade: presa enquanto escuta, livre depois de fechar", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    expect(await isPortBusy(port)).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await isPortBusy(port)).toBe(false);
  });
});
