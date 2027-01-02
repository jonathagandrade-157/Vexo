/**
 * JON-266 J-2 — rascunhos `supabase/migrations/20270102135000_panel_accent.sql` (paleta por loja) e `supabase/migrations/20270102121000_platform_settings.sql` (paleta
 * padrão da plataforma, só MASTER) exercitados num banco descartável.
 *
 * Os rascunhos NÃO estão em supabase/migrations/: cada teste abre uma transação, aplica os arquivos como superusuário, age
 * como `authenticated` / `anon` (o mesmo `SET ROLE` do PostgREST) e desfaz tudo no fim.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { expectPgError, pool, holdDraftDdl, withSuperuser } from "../integration/helpers/db";
import { buildFixtures, type Fixtures } from "../integration/helpers/fixtures";

const PANEL_ACCENT = readFileSync("supabase/migrations/20270102135000_panel_accent.sql", "utf8");
const PLATFORM_SETTINGS = readFileSync("supabase/migrations/20270102121000_platform_settings.sql", "utf8");

type Actor = { role: "authenticated"; userId: string } | { role: "anon" } | { role: "service_role" };

async function session<T>(fn: (c: PoolClient, as: (actor: Actor) => Promise<void>) => Promise<T>, drafts: string[] = [PANEL_ACCENT, PLATFORM_SETTINGS]): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
    for (const draft of drafts) await client.query(draft);
    const as = async (actor: Actor) => {
      await client.query("reset role");
      await client.query(`set local role ${actor.role}`);
      await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(actor.role === "authenticated" ? { role: "authenticated", sub: actor.userId } : { role: actor.role })]);
    };
    return await fn(client, as);
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

async function pgError(promise: Promise<unknown>) {
  return (await expectPgError(promise)) as Error & { code?: string; constraint?: string };
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("J-2: paleta por loja e padrão da plataforma (rascunhos)", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let releaseDdl: () => Promise<void>;
  let userSupport: string;

  beforeAll(async () => {
    releaseDdl = await holdDraftDdl();
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`j2-support-${randomUUID().slice(0, 8)}@fixtures.test`]);
      userSupport = rows[0]!.id;
      await c.query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT')", [userSupport]);
    });
  });
  afterAll(async () => {
    await releaseDdl();
    await pool.end();
  });

  const setAccent = (c: PoolClient, id: string, value: string | null) => c.query("update public.tenants set panel_accent = $2 where id = $1", [id, value]);

  describe("tenants.panel_accent (paleta da loja)", () => {
    it("toda loja existente nasce sem paleta (NULL = vale a padrão da plataforma)", async () => {
      await session(async (c) => {
        const { rows } = await c.query<{ panel_accent: string | null }>("select panel_accent from public.tenants where id in ($1, $2)", [fx.tenantA, fx.tenantB]);
        expect(rows.map((r) => r.panel_accent)).toEqual([null, null]);
      });
    });

    it("o dono grava um id de paleta, `store` e volta a NULL; um id ainda desconhecido ao banco passa (a lista é do código)", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        for (const value of ["blue", "graphite", "store", "futura", null]) expect((await setAccent(c, fx.tenantA, value)).rowCount, String(value)).toBe(1);
        const { rows } = await c.query<{ panel_accent: string | null }>("select panel_accent from public.tenants where id = $1", [fx.tenantA]);
        expect(rows[0]?.panel_accent).toBeNull();
      });
    });

    it.each([["Blue"], ["bl"], ["blue1"], ["azul-escuro"], ["a".repeat(17)], [""], ["blue "], ["<script>"], ["red;color:red"]])("recusa o formato `%s`", async (value) => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        const err = await pgError(setAccent(c, fx.tenantA, value));
        expect(err.code, err.message).toBe("23514");
        expect(err.constraint).toBe("tenants_panel_accent_format");
      });
    });

    it("só quem tem settings.update na loja grava: administrador sim; gerente, dono de outra loja e quem não é de loja nenhuma, não", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAAdmin });
        expect((await setAccent(c, fx.tenantA, "green")).rowCount, "admin").toBe(1);
        for (const [name, userId] of [["gerente", fx.userAManager], ["dono da B", fx.userBOwner], ["de fora", fx.userOutsider]] as const) {
          await as({ role: "authenticated", userId });
          expect((await setAccent(c, fx.tenantA, "pink")).rowCount, name).toBe(0);
        }
        await as({ role: "service_role" });
        const { rows } = await c.query<{ panel_accent: string | null }>("select panel_accent from public.tenants where id = $1", [fx.tenantA]);
        expect(rows[0]?.panel_accent).toBe("green");
      });
    });

    it("a paleta do painel não vaza para a vitrine: anon não lê a coluna nem grava", async () => {
      await session(async (c, as) => {
        await as({ role: "anon" });
        const read = await pgError(c.query("select panel_accent from public.tenants limit 1"));
        expect(read.code).toBe("42501");
        await c.query("rollback to savepoint x").catch(() => {});
      });
      await session(async (c, as) => {
        await as({ role: "anon" });
        const write = await pgError(c.query("update public.tenants set panel_accent = 'red' where id = $1", [fx.tenantA]));
        expect(write.code).toBe("42501");
      });
    });

    it("audita antes e depois, com o autor, só quando o valor muda", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        await setAccent(c, fx.tenantA, "orange");
        await setAccent(c, fx.tenantA, "orange"); // igual: sem evento
        await c.query("update public.tenants set description = 'outra descricao' where id = $1", [fx.tenantA]); // outra coluna
        await setAccent(c, fx.tenantA, null);
        await c.query("reset role");
        const { rows } = await c.query<{ before: { panel_accent: string | null }; after: { panel_accent: string | null }; actor_user_id: string }>(
          "select before, after, actor_user_id from public.audit_logs where tenant_id = $1 and action = 'TENANT_PANEL_ACCENT_UPDATED'",
          [fx.tenantA],
        );
        expect(rows).toHaveLength(2);
        const set = rows.find((r) => r.after.panel_accent === "orange");
        const cleared = rows.find((r) => r.after.panel_accent === null);
        expect(set).toMatchObject({ before: { panel_accent: null }, actor_user_id: fx.userAOwner });
        expect(cleared).toMatchObject({ before: { panel_accent: "orange" }, actor_user_id: fx.userAOwner });
      });
    });

    it("idempotente: aplicar duas vezes não quebra e a regra continua valendo", async () => {
      await session(async (c, as) => {
        await c.query(PANEL_ACCENT);
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await pgError(setAccent(c, fx.tenantA, "Blue"))).constraint).toBe("tenants_panel_accent_format");
      });
    });
  });

  describe("platform_settings (paleta padrão da plataforma, só MASTER)", () => {
    const upsert = (c: PoolClient, key: string, value: string) =>
      c.query("insert into public.platform_settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [key, value]);

    it("o MASTER grava e atualiza; o valor vale para leitura de qualquer pessoa autenticada", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userMaster });
        await upsert(c, "default_accent_painel", "blue");
        await upsert(c, "default_accent_painel", "green");
        await upsert(c, "default_accent_master", "graphite");
        for (const userId of [fx.userAOwner, fx.userOutsider, userSupport, fx.userMaster]) {
          await as({ role: "authenticated", userId });
          const { rows } = await c.query<{ key: string; value: string }>("select key, value from public.platform_settings order by key");
          expect(rows, userId).toEqual([{ key: "default_accent_master", value: "graphite" }, { key: "default_accent_painel", value: "green" }]);
        }
      });
    });

    it("lojista, suporte da plataforma e anon NÃO gravam (RLS) e anon nem lê", async () => {
      await session(async (c, as) => {
        for (const [name, userId] of [["dono da loja", fx.userAOwner], ["suporte", userSupport], ["de fora", fx.userOutsider]] as const) {
          await as({ role: "authenticated", userId });
          await c.query("savepoint s");
          const ins = await pgError(upsert(c, "default_accent_painel", "pink"));
          expect(ins.code, `${name}: ${ins.message}`).toBe("42501");
          await c.query("rollback to savepoint s");
        }
        await as({ role: "anon" });
        const read = await pgError(c.query("select * from public.platform_settings"));
        expect(read.code).toBe("42501");
      });
    });

    it("o suporte não altera nem uma linha que o MASTER já gravou", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userMaster });
        await upsert(c, "default_accent_painel", "blue");
        await as({ role: "authenticated", userId: userSupport });
        expect((await c.query("update public.platform_settings set value = 'pink' where key = 'default_accent_painel'")).rowCount).toBe(0);
        await as({ role: "service_role" });
        const { rows } = await c.query<{ value: string }>("select value from public.platform_settings where key = 'default_accent_painel'");
        expect(rows[0]?.value).toBe("blue");
      });
    });

    it("só chaves conhecidas e valor em formato seguro (o MASTER também não burla o banco)", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userMaster });
        for (const [key, value, constraint] of [
          ["chave_inventada", "blue", "platform_settings_key_known"],
          ["default_accent_painel", "Blue", "platform_settings_value_shape"],
          ["default_accent_painel", "b", "platform_settings_value_shape"],
          ["default_accent_painel", "red;color:red", "platform_settings_value_shape"],
          ["default_accent_painel", "a".repeat(17), "platform_settings_value_shape"],
        ] as const) {
          await c.query("savepoint s");
          const err = await pgError(upsert(c, key, value));
          expect(err.code, `${key}=${value}: ${err.message}`).toBe("23514");
          expect(err.constraint).toBe(constraint);
          await c.query("rollback to savepoint s");
        }
      });
    });

    it("não existe DELETE nem para o MASTER (voltar ao padrão é gravar `red`)", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userMaster });
        await upsert(c, "default_accent_painel", "blue");
        const err = await pgError(c.query("delete from public.platform_settings where key = 'default_accent_painel'"));
        expect(err.code).toBe("42501");
      });
    });

    it("quem e quando vêm do banco, nunca do cliente", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userMaster });
        await c.query("insert into public.platform_settings (key, value, updated_by, updated_at) values ('default_accent_master', 'pink', $1, '2000-01-01')", [fx.userOutsider]);
        const { rows } = await c.query<{ updated_by: string; recent: boolean }>("select updated_by, updated_at > now() - interval '1 minute' as recent from public.platform_settings where key = 'default_accent_master'");
        expect(rows[0]).toEqual({ updated_by: fx.userMaster, recent: true });
      });
    });

    it("audita a criação e a troca (tenant nulo, antes e depois), e não audita regravar o mesmo valor", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userMaster });
        await upsert(c, "default_accent_painel", "blue");
        await upsert(c, "default_accent_painel", "blue"); // igual: sem evento
        await upsert(c, "default_accent_painel", "orange");
        await c.query("reset role");
        const { rows } = await c.query<{ action: string; tenant_id: string | null; before: { value: string } | null; after: { value: string }; actor_user_id: string }>(
          "select action, tenant_id, before, after, actor_user_id from public.audit_logs where resource_type = 'platform_setting' and resource_id = 'default_accent_painel'",
        );
        expect(rows.map((r) => r.action).sort()).toEqual(["PLATFORM_SETTING_SET", "PLATFORM_SETTING_UPDATED"]);
        expect(rows.every((r) => r.tenant_id === null && r.actor_user_id === fx.userMaster)).toBe(true);
        expect(rows.find((r) => r.action === "PLATFORM_SETTING_UPDATED")).toMatchObject({ before: { value: "blue" }, after: { value: "orange" } });
      });
    });
  });
});
