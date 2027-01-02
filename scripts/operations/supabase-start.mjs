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
 * `--keep-data` troca o `stop --no-backup` por `stop` comum: é o caso da reinicialização da volta (homologation.yml),
 * em que o banco já migrado mora no volume e não pode ser apagado pela nova tentativa.
 *
 * Filtro (`redact`): linha que cita key, secret, jwt, token, password (ou chave, senha, segredo) some inteira; o que sobrar ainda passa por
 * máscara de JWT (`eyJ…`), de chaves `sb_publishable_`/`sb_secret_` e de senha em URL (`usuario:senha@`).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SENSITIVE_LINE = /key|secret|jwt|token|password|chave|senha|segredo/i;
const OMITTED = "[linha omitida: pode conter credencial]";
export const TAIL_LINES = 30;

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
    print: (line) => console.log(line),
  };
}

/**
 * Núcleo testável. `deps` traz start/stop/dockerPs/print; nada aqui toca o disco nem a rede.
 * Devolve 0 se alguma das duas tentativas subiu a pilha, 1 se as duas falharam.
 */
export function startWithRetry(options, deps) {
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

  for (const attempt of [1, 2]) {
    const result = deps.start([...workdirArgs, ...startArgs]);
    if (result.ok) {
      deps.print(`Supabase isolado subiu (${label}, tentativa ${attempt}); saída do CLI retida porque traz chaves locais.`);
      return 0;
    }
    diagnose(attempt, result.log);
    if (attempt === 1) {
      deps.print(`::warning::A subida de "${label}" falhou; derrubando a pilha e tentando uma vez mais.`);
      deps.stop(stopArgs);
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

function main() {
  const options = parseArgs(process.argv.slice(2));
  const logPath = options.log ?? join(mkdtempSync(join(tmpdir(), "supabase-start-")), "start.log");
  process.exit(startWithRetry(options, defaultDeps(logPath)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
