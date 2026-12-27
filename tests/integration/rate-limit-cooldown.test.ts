/**
 * JON-222 "Meus pedidos", revisão de 90ded7e (migration 20261227140000):
 * a espera entre códigos começa num instante escolhido e só é lida sem
 * gastar nada; e a limpeza de check_rate_limit não apaga mais a janela de
 * 24 h (o teto diário do e-mail) uma hora depois de ela começar.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";

const service = { role: "service_role" } as const;
const run = randomUUID().slice(0, 8);

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("espera e limpeza do limiter", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("espera: 0 antes de começar; ler não gasta; depois de começar, faltam até 60 s", async () => {
    const key = `buyer:code:cooldown:${run}`;
    const remaining = () => asActor(service, (c) => c.query<{ n: number }>("select public.rate_limit_cooldown_remaining($1, 60) as n", [key])).then((r) => r.rows[0]!.n);
    expect(await remaining()).toBe(0);
    expect(await remaining()).toBe(0);
    await asActor(service, (c) => c.query("select public.rate_limit_cooldown_start($1)", [key]), { commit: true });
    const left = await remaining();
    expect(left).toBeGreaterThanOrEqual(59);
    expect(left).toBeLessThanOrEqual(60);
    // Começou há 45 s: faltam 15.
    await withSuperuser((c) => c.query("update public.rate_limit_counters set window_start = clock_timestamp() - interval '45 seconds' where key = $1", [key]));
    expect(await remaining()).toBe(15);
    // Começar de novo deixa uma linha só por chave.
    await asActor(service, (c) => c.query("select public.rate_limit_cooldown_start($1)", [key]), { commit: true });
    const rows = await withSuperuser((c) => c.query("select count(*)::int as n from public.rate_limit_counters where key = $1", [key]));
    expect(rows.rows[0].n).toBe(1);
  });

  it("anon e authenticated não chamam as funções da espera", async () => {
    for (const actor of [{ role: "anon" } as const, { role: "authenticated", userId: randomUUID() } as const]) {
      const peek = await expectPgError(asActor(actor, (c) => c.query("select public.rate_limit_cooldown_remaining('x', 60)")));
      expect((peek as { code?: string }).code).toBe("42501");
      const start = await expectPgError(asActor(actor, (c) => c.query("select public.rate_limit_cooldown_start('x')")));
      expect((start as { code?: string }).code).toBe("42501");
    }
  });

  it("limpeza: guarda a janela de 24 h começada há 2 h; apaga a de mais de 25 h", async () => {
    const day = `buyer:code:email:day:${run}`;
    const stale = `stale:${run}`;
    await withSuperuser(async (c) => {
      await c.query("insert into public.rate_limit_counters (key, window_start, request_count) values ($1, clock_timestamp() - interval '2 hours', 7)", [day]);
      await c.query("insert into public.rate_limit_counters (key, window_start, request_count) values ($1, clock_timestamp() - interval '26 hours', 1)", [stale]);
    });
    await asActor(service, (c) => c.query("select * from public.check_rate_limit($1, 60, 10)", [`other:${run}`]), { commit: true });
    const left = await withSuperuser((c) => c.query("select key, request_count from public.rate_limit_counters where key = any($1::text[]) order by key", [[day, stale]]));
    expect(left.rows).toEqual([{ key: day, request_count: 7 }]);
  });
});
