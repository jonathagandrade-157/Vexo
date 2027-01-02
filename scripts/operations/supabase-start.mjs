#!/usr/bin/env node
/**
 * Sobe a pilha Supabase descartável do CI com UMA nova tentativa e diagnóstico seguro.
 *
 *   node scripts/operations/supabase-start.mjs --label <nome> [--log <arquivo>] [--workdir <pasta>] [--keep-data] \
 *        -- <argumentos do `supabase start`>
 *
 * Por que existe: a subida falhava de vez em quando (contêiner que não ficou saudável a tempo) e o job só dizia
 * "failed to start", sem nada para investigar, porque a saída do CLI traz as chaves locais. Este script:
 *   1. roda `supabase start` com a saída indo para um arquivo (nunca para o log do job);
 *   2. se falhar, imprime o diagnóstico FILTRADO (`docker ps -a` e as últimas 30 linhas do arquivo), derruba a pilha
 *      (`supabase stop --no-backup`) e tenta de novo uma vez;
 *   3. se falhar de novo, imprime o diagnóstico outra vez e termina com código 1.
 *
 * Entre as duas tentativas o script espera (até 60 s) as portas do `config.toml` ficarem livres: o `stop` devolve antes de o Docker
 * soltar o `0.0.0.0:<porta>`, e a 2ª subida morria com `driver failed programming external connectivity`. Se as portas seguirem
 * presas, remove (`docker rm -f`) SOMENTE os contêineres `supabase_*_<project_id>` da própria pilha (o volume do banco fica) e
 * espera mais um pouco. A 2ª tentativa acontece de qualquer jeito, com o estado das portas impresso.
 *
 * `--keep-data` troca o `stop --no-backup` por `stop` comum: é o caso da reinicialização da volta (homologation.yml),
 * em que o banco já migrado mora no volume e não pode ser apagado pela nova tentativa.
 *
 * Filtro (`redact`): linha que cita key, secret, jwt, token, password (ou chave, senha, segredo) some inteira; o que sobrar ainda passa por
 * máscara de JWT (`eyJ…`), de chaves `sb_publishable_`/`sb_secret_` e de senha em URL (`usuario:senha@`).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SENSITIVE_LINE = /key|secret|jwt|token|password|chave|senha|segredo/i;
const OMITTED = "[linha omitida: pode conter credencial]";
export const TAIL_LINES = 30;
export const PORT_WAIT_MS = 60_000;
export const PORT_WAIT_AFTER_REMOVE_MS = 15_000;
const PORT_POLL_MS = 1_000;

/** Remove de um texto tudo o que possa ser credencial. Nunca lança. */
export function redact(text) {
  return String(text ?? "")
    .split(/\r\n|\r|\n/)
    .map((line) => {
      if (SENSITIVE_LINE.test(line)) return OMITTED;
      return line
        .replace(/eyJ[\w-]*(?:\.[\w-]+)*/g, "[jwt]")
        .replace(/sb_(?:publishable|secret)_\S+/gi, "[chave]")
        .replace(/\/\/([^\s:/@]+):[^\s@]+@/g, "//$1:[senha]@");
    })
    .join("\n");
}

/** Últimas `count` linhas não vazias, já filtradas. */
export function safeTail(text, count = TAIL_LINES) {
  const lines = String(text ?? "").split(/\r\n|\r|\n/).filter((line) => line.trim() !== "");
  return redact(lines.slice(-count).join("\n"));
}

/**
 * Portas que a pilha publica no host, lidas do `config.toml`: chaves `port`, `smtp_port` e `pop3_port` de cada seção que não
 * esteja com `enabled = false`. Sem TOML completo: só o que este script precisa (seção, chave = número, enabled).
 */
export function portsFromConfig(text) {
  const sections = new Map();
  let current = "";
  for (const raw of String(text ?? "").split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const header = line.match(/^\[{1,2}\s*([^\]]+?)\s*\]{1,2}$/);
    if (header) {
      current = header[1];
      if (!sections.has(current)) sections.set(current, { ports: [], enabled: true });
      continue;
    }
    const entry = line.match(/^([a-z0-9_]+)\s*=\s*(.+)$/i);
    if (!entry) continue;
    const section = sections.get(current);
    if (!section) continue;
    const [, key, value] = entry;
    if (key === "enabled") section.enabled = value.trim() !== "false";
    else if (/^(?:port|smtp_port|pop3_port)$/.test(key) && /^\d+$/.test(value.trim())) section.ports.push(Number(value.trim()));
  }
  const ports = [];
  for (const section of sections.values()) if (section.enabled) ports.push(...section.ports);
  return [...new Set(ports)].sort((a, b) => a - b);
}

/** `project_id` do `config.toml` (nome dos contêineres é `supabase_<serviço>_<project_id>`). */
export function projectIdFromConfig(text) {
  const match = String(text ?? "").match(/^\s*project_id\s*=\s*"([^"]+)"/m);
  return match ? match[1] : null;
}

/** Dos nomes listados pelo `docker ps -a`, só os da pilha Supabase DESTE projeto. Nunca outro contêiner. */
export function stackContainerNames(names, projectId) {
  if (!projectId || !/^[\w.-]+$/.test(projectId)) return [];
  const escaped = projectId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^supabase_[a-z0-9_-]+_${escaped}$`);
  return String(names ?? "").split(/\r\n|\r|\n/).map((name) => name.trim()).filter((name) => pattern.test(name));
}

/** `true` se algo já atende na porta (conecta em 127.0.0.1; o Docker publica em 0.0.0.0). */
export function isPortBusy(port, host = "127.0.0.1", timeoutMs = 500) {
  return new Promise((resolvePromise) => {
    const socket = connect({ port, host });
    const finish = (busy) => {
      socket.destroy();
      resolvePromise(busy);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/**
 * Espera, até `timeoutMs`, todas as `ports` ficarem livres. Devolve `{ free, busy }` (busy = as que ainda estavam presas na
 * última conferência). `isBusy`, `sleep` e `now` são injetáveis para o teste não esperar de verdade.
 */
export async function waitForPortsFree({
  ports,
  timeoutMs = PORT_WAIT_MS,
  isBusy = isPortBusy,
  sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms)),
  now = Date.now,
}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    const states = await Promise.all(ports.map(async (port) => [port, await isBusy(port)]));
    const busy = states.filter(([, taken]) => taken).map(([port]) => port);
    if (busy.length === 0) return { free: true, busy: [] };
    if (now() >= deadline) return { free: false, busy };
    await sleep(PORT_POLL_MS);
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return { status: result.status ?? 1, output, error: result.error };
}

function defaultDeps(logPath) {
  return {
    /** `supabase start`: a saída inteira vai para o arquivo e nada dela é impressa. */
    start(args) {
      const result = run("supabase", ["start", ...args]);
      writeFileSync(logPath, result.output, { mode: 0o600 });
      return { ok: result.status === 0, log: result.output };
    },
    stop(args) {
      return run("supabase", ["stop", ...args]).status === 0;
    },
    dockerPs() {
      return run("docker", ["ps", "-a", "--format", "{{.Names}}\t{{.Status}}\t{{.Image}}"]).output;
    },
    /** Portas do `config.toml` do alvo e o `project_id` dele. Sem arquivo legível: sem portas (não espera nada). */
    stackInfo(workdir) {
      try {
        const text = readFileSync(join(workdir ?? ".", "supabase", "config.toml"), "utf8");
        return { ports: portsFromConfig(text), projectId: projectIdFromConfig(text) };
      } catch {
        return { ports: [], projectId: null };
      }
    },
    waitPortsFree: (ports, timeoutMs) => waitForPortsFree({ ports, timeoutMs }),
    /** `docker rm -f` só dos contêineres da pilha deste projeto; devolve quantos nomes tentou remover. */
    removeStackContainers(projectId) {
      const names = stackContainerNames(run("docker", ["ps", "-a", "--format", "{{.Names}}"]).output, projectId);
      if (names.length > 0) run("docker", ["rm", "-f", ...names]);
      return names;
    },
    print: (line) => console.log(line),
  };
}

/**
 * Núcleo testável. `deps` traz start/stop/dockerPs/stackInfo/waitPortsFree/removeStackContainers/print; nada aqui toca o disco nem a rede.
 * Devolve 0 se alguma das duas tentativas subiu a pilha, 1 se as duas falharam.
 */
export async function startWithRetry(options, deps) {
  const { label, startArgs, workdir, keepData } = options;
  const workdirArgs = workdir ? ["--workdir", workdir] : [];
  const stopArgs = [...workdirArgs, ...(keepData ? [] : ["--no-backup"])];
  const diagnose = (attempt, log) => {
    deps.print(`::group::Diagnóstico de "${label}" (tentativa ${attempt}; credenciais filtradas)`);
    deps.print("docker ps -a:");
    deps.print(redact(deps.dockerPs()).trim() || "(sem contêineres)");
    deps.print(`Últimas ${TAIL_LINES} linhas do supabase start:`);
    deps.print(safeTail(log));
    deps.print("::endgroup::");
  };

  /** O `stop` volta antes de o Docker soltar as portas: espera; se seguirem presas, remove só a pilha deste projeto. */
  const releasePorts = async () => {
    const { ports, projectId } = deps.stackInfo(workdir);
    if (ports.length === 0) return;
    let state = await deps.waitPortsFree(ports, PORT_WAIT_MS);
    if (state.free) {
      deps.print(`Portas da pilha livres (${ports.join(", ")}).`);
      return;
    }
    deps.print(`::warning::Portas ainda presas depois de ${PORT_WAIT_MS / 1000} s: ${state.busy.join(", ")}. Removendo os contêineres supabase_*_${projectId ?? "?"} desta pilha.`);
    const removed = projectId ? deps.removeStackContainers(projectId) : [];
    deps.print(removed.length > 0 ? `Contêineres removidos: ${removed.join(", ")}.` : "Nenhum contêiner desta pilha para remover.");
    state = await deps.waitPortsFree(ports, PORT_WAIT_AFTER_REMOVE_MS);
    deps.print(state.free ? "Portas livres depois da remoção." : `::warning::Portas seguem presas (${state.busy.join(", ")}); a segunda tentativa vai mesmo assim.`);
  };

  for (const attempt of [1, 2]) {
    const result = await deps.start([...workdirArgs, ...startArgs]);
    if (result.ok) {
      deps.print(`Supabase isolado subiu (${label}, tentativa ${attempt}); saída do CLI retida porque traz chaves locais.`);
      return 0;
    }
    diagnose(attempt, result.log);
    if (attempt === 1) {
      deps.print(`::warning::A subida de "${label}" falhou; derrubando a pilha e tentando uma vez mais.`);
      deps.stop(stopArgs);
      await releasePorts();
    }
  }
  deps.print(`::error::O Supabase isolado de "${label}" não subiu nem na segunda tentativa. O diagnóstico acima é o que há de seguro para ler.`);
  return 1;
}

function parseArgs(argv) {
  const separator = argv.indexOf("--");
  const own = separator === -1 ? argv : argv.slice(0, separator);
  const startArgs = separator === -1 ? [] : argv.slice(separator + 1);
  const options = { label: "supabase", startArgs, keepData: false };
  for (let index = 0; index < own.length; index += 1) {
    const flag = own[index];
    if (flag === "--keep-data") options.keepData = true;
    else if (flag === "--label") options.label = own[++index];
    else if (flag === "--log") options.log = own[++index];
    else if (flag === "--workdir") options.workdir = own[++index];
    else throw new Error(`Argumento desconhecido: ${flag}`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const logPath = options.log ?? join(mkdtempSync(join(tmpdir(), "supabase-start-")), "start.log");
  process.exit(await startWithRetry(options, defaultDeps(logPath)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
