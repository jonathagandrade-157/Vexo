import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * K0 — o contador por cima das funções que já existem no banco
 * (check_rate_limit, rate_limit_cooldown_remaining, rate_limit_cooldown_start).
 * Um emulador de `rate_limit_counters` com relógio controlado reproduz o SQL
 * dessas três funções, para provar o que a regra depende delas: acerto e
 * desbloqueio não apagam linhas, só gravam marcas que o estado compara.
 */
interface Row { key: string; start: number; count: number }
let rows: Row[] = [];
let clock = 1_800_000_000_000; // ms
const seconds = () => clock / 1000;

const fake = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("@/lib/security/rate-limit", () => ({
  countRateLimit: vi.fn(async (key: string, window: number, max: number) => {
    const start = Math.floor(seconds() / window) * window;
    let row = rows.find((r) => r.key === key && r.start === start);
    if (row) row.count += 1;
    else rows.push((row = { key, start, count: 1 }));
    return { allowed: row.count <= max, count: row.count, retryAfterSeconds: Math.max(0, Math.ceil(start + window - seconds())) };
  }),
  cooldownRemaining: vi.fn(async (key: string, window: number) => {
    const live = rows.filter((r) => r.key === key && r.start > seconds() - window);
    return live.length ? Math.max(...live.map((r) => Math.max(0, Math.ceil(r.start + window - seconds())))) : 0;
  }),
  startCooldown: vi.fn(async (key: string) => {
    rows = rows.filter((r) => r.key !== key);
    rows.push({ key, start: seconds(), count: 1 });
    return true;
  }),
}));

import { LOCKOUT_POLICY, lockSecondsFor } from "@/features/auth/lockout/policy";
import { activeLockRemaining, rpcLockoutStore } from "@/features/auth/lockout/store";

const advance = (s: number) => { clock += s * 1000; };
const H = "hash-da-conta";

beforeEach(() => {
  rows = [];
  clock = 1_800_000_000_000;
  fake.rows = [];
});

describe("estado do bloqueio sobre as funções existentes", () => {
  it("livre, bloqueia por 15 min, libera sozinho", async () => {
    expect(await rpcLockoutStore.accountLockRemaining(H)).toBe(0);
    expect(await rpcLockoutStore.lockAccount(H, "merchant")).toEqual({ level: 1, seconds: 900 });
    expect(await rpcLockoutStore.accountLockRemaining(H)).toBe(900);
    advance(600);
    expect(await rpcLockoutStore.accountLockRemaining(H)).toBe(300);
    advance(301);
    expect(await rpcLockoutStore.accountLockRemaining(H)).toBe(0);
  });

  it("escala 15 min → 1 h → 24 h dentro da janela de escalada", async () => {
    clock = Math.floor(1_800_000_000 / 86_400) * 86_400_000 + 10_000; // começo da janela de 24 h
    const levels: unknown[] = [];
    for (const wait of [901, 3_601, 0]) {
      levels.push(await rpcLockoutStore.lockAccount(H, "merchant"));
      advance(wait);
    }
    expect(levels).toEqual([{ level: 1, seconds: 900 }, { level: 2, seconds: 3_600 }, { level: 3, seconds: 86_400 }]);
    expect(lockSecondsFor("merchant", 7)).toBe(86_400); // a última faixa vale para os seguintes
    expect(lockSecondsFor("master", 1)).toBe(1_800);
  });

  it("o master começa em 30 min", async () => {
    expect(await rpcLockoutStore.lockAccount(H, "master")).toEqual({ level: 1, seconds: 1_800 });
    expect(await rpcLockoutStore.accountLockRemaining(H)).toBe(1_800);
  });

  it("desbloquear tira o bloqueio, zera a contagem e a escalada", async () => {
    await rpcLockoutStore.lockAccount(H, "merchant");
    await rpcLockoutStore.lockAccount(H, "merchant"); // 2º bloqueio: 1 h
    advance(5);
    expect(await rpcLockoutStore.unlockAccount(H)).toBe(true);
    expect(await rpcLockoutStore.accountLockRemaining(H)).toBe(0);
    expect(await rpcLockoutStore.lockAccount(H, "merchant")).toEqual({ level: 1, seconds: 900 });
  });

  it("um bloqueio novo depois do desbloqueio volta a valer", async () => {
    await rpcLockoutStore.lockAccount(H, "merchant");
    advance(5);
    await rpcLockoutStore.unlockAccount(H);
    advance(5);
    await rpcLockoutStore.lockAccount(H, "merchant");
    expect(await rpcLockoutStore.accountLockRemaining(H)).toBeGreaterThan(0);
  });

  it("a contagem de tentativas é atômica, por conta, e o acerto zera", async () => {
    expect(await rpcLockoutStore.beginAttempt(H)).toBe(1);
    expect(await rpcLockoutStore.beginAttempt(H)).toBe(2);
    expect(await rpcLockoutStore.beginAttempt("outra")).toBe(1);
    await rpcLockoutStore.clearAttempts(H);
    expect(await rpcLockoutStore.beginAttempt(H)).toBe(1);
  });

  it("iniciar o bloqueio zera a contagem: depois dele, 3 novas falhas são necessárias", async () => {
    for (let i = 0; i < LOCKOUT_POLICY.maxFailures; i += 1) await rpcLockoutStore.beginAttempt(H);
    await rpcLockoutStore.lockAccount(H, "merchant");
    expect(await rpcLockoutStore.beginAttempt(H)).toBe(1);
  });

  it("o IP conta falhas de qualquer e-mail e o bloqueio dele dura 1 h", async () => {
    let last: number | null = 0;
    for (let i = 0; i < LOCKOUT_POLICY.ipMaxFailures; i += 1) last = await rpcLockoutStore.recordIpFailure("203.0.113.9");
    expect(last).toBe(LOCKOUT_POLICY.ipMaxFailures);
    expect(await rpcLockoutStore.ipLockRemaining("203.0.113.9")).toBe(0);
    await rpcLockoutStore.lockIp("203.0.113.9");
    expect(await rpcLockoutStore.ipLockRemaining("203.0.113.9")).toBe(3_600);
    advance(3_601);
    expect(await rpcLockoutStore.ipLockRemaining("203.0.113.9")).toBe(0);
  });

  it("nenhuma chave guarda o e-mail: só o hash recebido", async () => {
    await rpcLockoutStore.beginAttempt(H);
    await rpcLockoutStore.lockAccount(H, "merchant");
    await rpcLockoutStore.unlockAccount(H);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.key).toMatch(/^authlock:(at|lv|lk|ul):hash-da-conta/);
  });
});

describe("activeLockRemaining", () => {
  it("bloqueio mais velho que o desbloqueio não vale; mais novo vale", () => {
    // desbloqueio há 10 s (restante = 86400 − 10)
    const unlockRemaining = 86_400 - 10;
    expect(activeLockRemaining([{ seconds: 900, remaining: 900 - 60 }], unlockRemaining, 86_400)).toBe(0); // começou há 60 s
    expect(activeLockRemaining([{ seconds: 900, remaining: 900 - 3 }], unlockRemaining, 86_400)).toBeGreaterThan(0); // há 3 s
  });

  it("sem marca de desbloqueio, vale o maior restante", () => {
    expect(activeLockRemaining([{ seconds: 900, remaining: 100 }, { seconds: 3_600, remaining: 3_000 }], 0, 86_400)).toBe(3_000);
  });
});
