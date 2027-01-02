import { describe, expect, it, vi } from "vitest";

import { beginSignIn, finishSignIn, type AccountInfo, type BeginResult, type LockoutDeps, type SignInContext } from "@/features/auth/lockout/service";
import { LOCKOUT_POLICY, lockSecondsFor, type LockoutRole } from "@/features/auth/lockout/policy";
import type { LockoutStore } from "@/features/auth/lockout/store";

/** Armazém em memória com a mesma semântica da interface (sem relógio: o bloqueio só muda com `unlock`). */
function memoryStore(options: { down?: boolean } = {}) {
  const attempts = new Map<string, number>();
  const levels = new Map<string, number>();
  const locked = new Map<string, number>();
  const ipFailures = new Map<string, number>();
  const ipLocked = new Set<string>();
  const unavailable = () => options.down === true;
  const store: LockoutStore = {
    accountLockRemaining: async (key) => (unavailable() ? null : locked.get(key) ?? 0),
    ipLockRemaining: async (ip) => (unavailable() ? null : ipLocked.has(ip) ? 3_600 : 0),
    beginAttempt: async (key) => {
      if (unavailable()) return null;
      attempts.set(key, (attempts.get(key) ?? 0) + 1);
      return attempts.get(key)!;
    },
    clearAttempts: async (key) => (attempts.delete(key), true),
    lockAccount: async (key, role) => {
      const level = (levels.get(key) ?? 0) + 1;
      levels.set(key, level);
      const seconds = lockSecondsFor(role, level);
      locked.set(key, seconds);
      attempts.delete(key);
      return { level, seconds };
    },
    unlockAccount: async (key) => (locked.delete(key), attempts.delete(key), levels.delete(key), true),
    recordIpFailure: async (ip) => {
      ipFailures.set(ip, (ipFailures.get(ip) ?? 0) + 1);
      return ipFailures.get(ip)!;
    },
    lockIp: async (ip) => (ipLocked.add(ip), true),
  };
  return { store, attempts, locked };
}

function setup(account: AccountInfo = { role: "merchant", userId: "u1" }, options: { down?: boolean } = {}) {
  const memory = memoryStore(options);
  const log = vi.fn();
  const deps: LockoutDeps = { store: memory.store, accountOf: async () => account, emailKey: (email) => `h(${email})`, log };
  return { ...memory, deps, log };
}

const ctx: SignInContext = { email: "pessoa@example.test", ip: "203.0.113.5" };
const go = (result: BeginResult) => {
  if (result.kind !== "go") throw new Error(`esperava go, veio ${result.kind}`);
  return result;
};

/** Uma tentativa de login: devolve o que a tela mostraria. */
async function attempt(deps: LockoutDeps, passwordOk: boolean, context = ctx) {
  const begun = await beginSignIn(context, deps);
  if (begun.kind !== "go") return { phase: begun.kind } as const;
  const outcome = await finishSignIn(begun, passwordOk, deps);
  return { phase: "checked", ...outcome } as const;
}

describe("K0 — 3 senhas erradas bloqueiam", () => {
  it("2 falhas e um acerto zeram: as 2 seguintes não bloqueiam", async () => {
    const { deps } = setup();
    await attempt(deps, false);
    await attempt(deps, false);
    expect(await attempt(deps, true)).toMatchObject({ locked: null });
    expect(await attempt(deps, false)).toMatchObject({ locked: null, lastAttempt: false });
    expect(await attempt(deps, false)).toMatchObject({ locked: null, lastAttempt: true });
  });

  it("a 3ª falha bloqueia por 15 min; depois disso a senha nem é conferida", async () => {
    const { deps } = setup();
    expect(await attempt(deps, false)).toMatchObject({ locked: null });
    expect(await attempt(deps, false)).toMatchObject({ locked: null });
    expect(await attempt(deps, false)).toMatchObject({ locked: { level: 1, seconds: 900 } });
    // Mesmo com a senha certa, o login é negado antes de conferir.
    expect((await attempt(deps, true)).phase).toBe("blocked");
    expect((await attempt(deps, false)).phase).toBe("blocked");
  });

  it('"resta 1 tentativa" só aparece depois da 2ª falha', async () => {
    const { deps } = setup();
    expect(await attempt(deps, false)).toMatchObject({ lastAttempt: false });
    expect(await attempt(deps, false)).toMatchObject({ lastAttempt: true });
    expect(await attempt(deps, false)).toMatchObject({ lastAttempt: false, locked: { level: 1 } });
  });

  it("escala 15 min → 1 h → 24 h a cada novo bloqueio (o bloqueio anterior já expirou)", async () => {
    const { deps, locked } = setup();
    const seconds: number[] = [];
    const noIp = { ...ctx, ip: null }; // a regra por IP tem teste próprio
    for (let round = 0; round < 4; round += 1) {
      await attempt(deps, false, noIp);
      await attempt(deps, false, noIp);
      const third = await attempt(deps, false, noIp);
      seconds.push(third.phase === "checked" ? third.locked!.seconds : -1);
      locked.clear(); // o tempo do bloqueio passou; o nível de escalada continua
    }
    expect(seconds).toEqual([900, 3_600, 86_400, 86_400]);
  });

  it("master: 30 min no primeiro bloqueio", async () => {
    const { deps } = setup({ role: "master", userId: "m1" });
    await attempt(deps, false);
    await attempt(deps, false);
    expect(await attempt(deps, false)).toMatchObject({ locked: { seconds: 1_800 } });
  });

  it("e-mail sem conta recebe exatamente o mesmo tratamento (mesmos resultados, mesmo bloqueio)", async () => {
    const existing = setup({ role: "merchant", userId: "u1" });
    const ghost = setup({ role: "merchant", userId: null });
    const run = async (deps: LockoutDeps) => [await attempt(deps, false), await attempt(deps, false), await attempt(deps, false), await attempt(deps, false)];
    expect(await run(ghost.deps)).toEqual(await run(existing.deps));
  });
});

describe("K0 — contador fora do ar", () => {
  it("lojista: falha aberta (a senha segue sendo conferida pelo Auth) e registra o erro", async () => {
    const { deps, log } = setup({ role: "merchant", userId: "u1" }, { down: true });
    const begun = go(await beginSignIn(ctx, deps));
    expect(begun.attempt).toBe(0);
    expect(log).toHaveBeenCalledWith("store_unavailable", expect.objectContaining({ strict: false }));
  });

  it("master: falha fechada, nega o login e pede para tentar de novo", async () => {
    const { deps } = setup({ role: "master", userId: "m1" }, { down: true });
    expect((await beginSignIn(ctx, deps)).kind).toBe("unavailable");
  });
});

describe("K0 — IP", () => {
  it("10 falhas de e-mails diferentes bloqueiam o IP: até a senha certa de outro e-mail é negada", async () => {
    const { deps } = setup();
    for (let i = 0; i < LOCKOUT_POLICY.ipMaxFailures; i += 1) {
      await attempt(deps, false, { email: `alvo${i}@example.test`, ip: "198.51.100.7" });
    }
    expect((await attempt(deps, true, { email: "outra@example.test", ip: "198.51.100.7" })).phase).toBe("blocked");
    // Outro IP continua livre.
    expect((await attempt(deps, true, { email: "outra@example.test", ip: "198.51.100.8" })).phase).toBe("checked");
  });

  it("acertos não contam contra o IP (vários funcionários atrás do mesmo IP)", async () => {
    const { deps } = setup();
    for (let i = 0; i < 25; i += 1) expect((await attempt(deps, true, { email: `p${i}@example.test`, ip: "198.51.100.9" })).phase).toBe("checked");
  });

  it("sem IP confiável, não há regra por IP", async () => {
    const { deps } = setup();
    for (let i = 0; i < 12; i += 1) await attempt(deps, false, { email: `x${i}@example.test`, ip: null });
    expect((await attempt(deps, true, { email: "y@example.test", ip: null })).phase).toBe("checked");
  });
});

describe("K0 — corrida e desbloqueio", () => {
  it("tentativas paralelas além da 3ª são negadas sem conferir a senha", async () => {
    const { deps } = setup();
    const results = await Promise.all(Array.from({ length: 8 }, () => beginSignIn(ctx, deps)));
    expect(results.filter((r) => r.kind === "go")).toHaveLength(LOCKOUT_POLICY.maxFailures);
    expect(results.filter((r) => r.kind === "blocked")).toHaveLength(8 - LOCKOUT_POLICY.maxFailures);
  });

  it("desbloquear (redefinição ou master) devolve o acesso e zera a contagem", async () => {
    const { deps, store } = setup();
    await attempt(deps, false);
    await attempt(deps, false);
    await attempt(deps, false);
    expect((await attempt(deps, true)).phase).toBe("blocked");
    await store.unlockAccount("h(pessoa@example.test)");
    expect(await attempt(deps, false)).toMatchObject({ locked: null, lastAttempt: false });
  });
});

describe("K0 — papéis", () => {
  it.each<LockoutRole>(["merchant", "master"])("o papel %s só muda a duração, não a quantidade", async (role) => {
    const { deps } = setup({ role, userId: "u" });
    await attempt(deps, false);
    await attempt(deps, false);
    expect(await attempt(deps, false)).toMatchObject({ locked: { level: 1, seconds: lockSecondsFor(role, 1) } });
  });
});

describe("papel do aviso (K0)", () => {
  const ctx: SignInContext = { email: "a@example.test", ip: null };
  const depsFor = (account: AccountInfo): LockoutDeps => ({ store: memoryStore().store, accountOf: async () => account, emailKey: (e) => e, log: () => undefined });

  it("master de verdade: rigor e aviso de master", async () => {
    const begun = await beginSignIn(ctx, depsFor({ role: "master", userId: "u-1" }));
    expect(begun).toMatchObject({ kind: "go", role: "master", noticeRole: "master" });
  });

  it("consulta falhou (regra estrita por precaução): mantém o rigor, mas o aviso é do tipo lojista, ao dono", async () => {
    const begun = await beginSignIn(ctx, depsFor({ role: "master", userId: "u-1", strictFallback: true }));
    expect(begun).toMatchObject({ kind: "go", role: "master", noticeRole: "merchant", userId: "u-1" });
  });

  it("lojista: aviso de lojista", async () => {
    const begun = await beginSignIn(ctx, depsFor({ role: "merchant", userId: "u-2" }));
    expect(begun).toMatchObject({ kind: "go", role: "merchant", noticeRole: "merchant" });
  });
});
