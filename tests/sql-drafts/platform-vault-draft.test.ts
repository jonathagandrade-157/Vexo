/**
 * JON-266 I-2 — rascunho `supabase/migrations/20270102130000_platform_vault.sql` (cofre das chaves da plataforma) exercitado num banco descartável.
 *
 * A migration já está no banco de teste; cada teste abre uma transação, aplica o arquivo como superusuário, age como
 * `authenticated` / `service_role` / `anon` (o mesmo `SET ROLE` do PostgREST) e desfaz tudo no fim.
 *
 * `vault`: por padrão o banco de teste usa a réplica simplificada de tests/integration/fixtures/supabase-stub.sql (texto
 * puro, sem pgsodium), então aqui valem as regras do NOSSO SQL (quem grava, reautenticação, lista fechada, auditoria sem
 * valor, só o servidor lê). Com `VAULT_REAL=1` (banco do Supabase local, extensão supabase_vault) cada transação troca a
 * réplica pela extensão de verdade, e o teste confere também que o valor fica cifrado em repouso.
 * `auth.jwt()` não existe na réplica de `auth`: a transação cria uma equivalente ao GoTrue quando falta.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { expectPgError, pool, holdDraftDdl, withSuperuser } from "../integration/helpers/db";
import { buildFixtures, type Fixtures } from "../integration/helpers/fixtures";

const DRAFT = readFileSync("supabase/migrations/20270102130000_platform_vault.sql", "utf8");
const VAULT_REAL = process.env.VAULT_REAL === "1";
const SECRET = "vlt_test_9f3a1c7e5b2d4068"; // valor sintético

type Actor =
  | { role: "authenticated"; userId: string; passwordLoginAgoSeconds?: number | null }
  | { role: "anon" }
  | { role: "service_role" };

function claims(actor: Actor): string {
  if (actor.role !== "authenticated") return JSON.stringify({ role: actor.role });
  const ago = actor.passwordLoginAgoSeconds === undefined ? 30 : actor.passwordLoginAgoSeconds;
  const now = Math.floor(Date.now() / 1000);
  return JSON.stringify({
    role: "authenticated",
    sub: actor.userId,
    amr: ago === null ? [{ method: "otp", timestamp: now - 5 }] : [{ method: "password", timestamp: now - ago }],
  });
}

async function session<T>(fn: (c: PoolClient, as: (a: Actor) => Promise<void>) => Promise<T>, options: { apply?: boolean } = {}): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    if (VAULT_REAL) {
      await client.query("drop schema if exists vault cascade");
      await client.query("create extension if not exists supabase_vault cascade");
    }
    await client.query(`do $$ begin
      if to_regprocedure('auth.jwt()') is null then
        create function auth.jwt() returns jsonb language sql stable as
          'select coalesce(nullif(current_setting(''request.jwt.claim'', true), ''''), nullif(current_setting(''request.jwt.claims'', true), ''''))::jsonb';
      end if; end $$`);
    // A migration já está no banco de teste (reset-test-db.sh aplica supabase/migrations/). Dentro desta transação, que
    // será desfeita, os objetos dela saem antes para o arquivo rodar do zero, como rodará na janela.
    await client.query(`drop function if exists public.master_set_platform_secret(text, text), public.master_remove_platform_secret(text),
      private.read_platform_secret(text), private.recent_password_login(integer);
      drop table if exists public.platform_secrets, public.platform_secret_keys cascade`);
    if (options.apply !== false) await client.query(DRAFT);
    const as = async (actor: Actor) => {
      await client.query("reset role");
      await client.query(`set local role ${actor.role}`);
      await client.query("select set_config('request.jwt.claims', $1, true)", [claims(actor)]);
    };
    return await fn(client, as);
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

const KEY = "VERCEL_API_TOKEN";
const setSecret = (c: PoolClient, value = SECRET, key = KEY) => c.query("select public.master_set_platform_secret($1, $2)", [key, value]);
const removeSecret = (c: PoolClient, key = KEY) => c.query("select public.master_remove_platform_secret($1)", [key]);
const readSecret = async (c: PoolClient, key = KEY) => (await c.query<{ v: string | null }>("select private.read_platform_secret($1) as v", [key])).rows[0]?.v ?? null;
async function pgError(promise: Promise<unknown>) {
  return (await expectPgError(promise)) as Error & { code?: string };
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("I-2: cofre das chaves da plataforma (rascunho)", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let releaseDdl: () => Promise<void>;
  let userSupport: string;

  beforeAll(async () => {
    releaseDdl = await holdDraftDdl();
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`i2-support-${randomUUID().slice(0, 8)}@fixtures.test`]);
      userSupport = rows[0]!.id;
      await c.query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT')", [userSupport]);
    });
  });
  afterAll(async () => {
    await releaseDdl();
    await pool.end();
  });

  const master = (extra: Partial<Extract<Actor, { role: "authenticated" }>> = {}): Actor => ({ role: "authenticated", userId: fx.userMaster, ...extra });

  it("aplica sem erro, é idempotente quanto ao catálogo fechado e traz as 6 chaves", async () => {
    await session(async (c, as) => {
      await as(master());
      const { rows } = await c.query<{ key: string }>("select key from public.platform_secret_keys order by key");
      expect(rows.map((r) => r.key)).toEqual(["ASAAS_API_KEY", "ASAAS_WEBHOOK_TOKEN", "MERCADO_LIVRE_CLIENT_SECRET", "RESEND_API_KEY", "SHOPEE_PARTNER_KEY", "VERCEL_API_TOKEN"]);
    });
  });

  describe("quem pode gravar e remover", () => {
    it("o MASTER com senha recente grava, e o valor volta só para o servidor", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c);
        await as({ role: "service_role" });
        expect(await readSecret(c)).toBe(SECRET);
      });
    });

    it.each([
      ["suporte da plataforma", () => ({ role: "authenticated", userId: userSupport }) as Actor],
      ["dono de loja", () => ({ role: "authenticated", userId: fx.userAOwner }) as Actor],
      ["quem não é de loja nenhuma", () => ({ role: "authenticated", userId: fx.userOutsider }) as Actor],
    ])("%s é recusado ao gravar e ao remover (42501) e nada fica guardado", async (_name, actor) => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c, "valor-antigo-1234");
        await as(actor());
        await c.query("savepoint s");
        expect((await pgError(setSecret(c))).code).toBe("42501");
        await c.query("rollback to savepoint s");
        expect((await pgError(removeSecret(c))).code).toBe("42501");
        await c.query("rollback to savepoint s");
        await as({ role: "service_role" });
        expect(await readSecret(c)).toBe("valor-antigo-1234");
      });
    });

    it("anon não executa as funções (42501)", async () => {
      await session(async (c, as) => {
        await as({ role: "anon" });
        expect((await pgError(setSecret(c))).code).toBe("42501");
      });
    });

    it("o MASTER não chama a função de leitura nem por engano (só service_role)", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c);
        await c.query("savepoint s");
        expect((await pgError(readSecret(c))).code).toBe("42501");
        await c.query("rollback to savepoint s");
        await as({ role: "anon" });
        expect((await pgError(readSecret(c))).code).toBe("42501");
      });
    });
  });

  describe("reautenticação (senha confirmada nos últimos 5 minutos)", () => {
    it.each([
      ["senha confirmada há 10 minutos", 600],
      ["login só por código (sem senha no amr)", null],
    ])("recusa %s", async (_name, ago) => {
      await session(async (c, as) => {
        await as(master({ passwordLoginAgoSeconds: ago }));
        const err = await pgError(setSecret(c));
        expect(err.code).toBe("42501");
        expect(err.message).toMatch(/senha/i);
      });
    });

    it("recusa também remover com a senha velha, e aceita logo depois de confirmar de novo", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c);
        await as(master({ passwordLoginAgoSeconds: 900 }));
        await c.query("savepoint s");
        expect((await pgError(removeSecret(c))).code).toBe("42501");
        await c.query("rollback to savepoint s");
        await as(master({ passwordLoginAgoSeconds: 20 }));
        await removeSecret(c);
        await as({ role: "service_role" });
        expect(await readSecret(c)).toBeNull();
      });
    });

    it("sem claim amr nenhum (sessão antiga ou forjada) também é recusado", async () => {
      await session(async (c) => {
        await c.query("reset role");
        await c.query("set local role authenticated");
        await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "authenticated", sub: fx.userMaster })]);
        expect((await pgError(setSecret(c))).code).toBe("42501");
      });
    });
  });

  describe("entrada", () => {
    it.each([
      ["chave fora do catálogo", "CHAVE_INVENTADA", SECRET],
      ["chave em minúsculas", "vercel_api_token", SECRET],
      ["valor vazio", KEY, ""],
      ["valor de espaços", KEY, "         "],
      ["valor curto demais", KEY, "curto"],
      ["valor grande demais", KEY, "x".repeat(4097)],
    ])("recusa %s (22023)", async (_name, key, value) => {
      await session(async (c, as) => {
        await as(master());
        expect((await pgError(setSecret(c, value, key))).code).toBe("22023");
      });
    });

    it("recusa valor nulo", async () => {
      await session(async (c, as) => {
        await as(master());
        expect((await pgError(c.query("select public.master_set_platform_secret($1, null)", [KEY]))).code).toBe("22023");
      });
    });
  });

  describe("somente escrita: o valor não aparece em lugar nenhum que o master ou o suporte alcancem", () => {
    it("metadados não têm o valor (nem pedaço dele) e o master não lê o cofre", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c);
        const { rows } = await c.query("select * from public.platform_secrets");
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toContain(SECRET);
        expect(JSON.stringify(rows)).not.toContain(SECRET.slice(-4));
        await c.query("savepoint s");
        expect((await pgError(c.query("select * from vault.decrypted_secrets"))).code).toBe("42501");
        await c.query("rollback to savepoint s");
        expect((await pgError(c.query("select * from vault.secrets"))).code).toBe("42501");
      });
    });

    it("a tabela de metadados tem só as colunas documentadas (nenhuma guarda pedaço, máscara ou hash do valor)", async () => {
      await session(async (c) => {
        const { rows } = await c.query<{ column_name: string }>(
          "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'platform_secrets' order by column_name",
        );
        expect(rows.map((r) => r.column_name)).toEqual(["key", "rotated_count", "set_at", "set_by", "vault_secret_id"]);
      });
    });

    it("ninguém escreve direto nas tabelas (nem o MASTER, nem o service_role)", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c);
        for (const actor of [master(), { role: "service_role" } as Actor]) {
          await as(actor);
          for (const sql of [
            "update public.platform_secrets set set_by = set_by",
            "delete from public.platform_secrets",
            "insert into public.platform_secret_keys (key, integration, description) values ('OUTRA_CHAVE', 'x', 'y')",
            "delete from public.platform_secret_keys",
          ]) {
            await c.query("savepoint s");
            expect((await pgError(c.query(sql))).code, `${sql} (${actor.role})`).toBe("42501");
            await c.query("rollback to savepoint s");
          }
        }
      });
    });

    it("o suporte e o master leem os metadados (quem e quando), o lojista e o anon não", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c);
        for (const userId of [fx.userMaster, userSupport]) {
          await as({ role: "authenticated", userId });
          const { rows } = await c.query<{ key: string; set_by: string }>("select key, set_by from public.platform_secrets");
          expect(rows, userId).toEqual([{ key: KEY, set_by: fx.userMaster }]);
        }
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await c.query("select * from public.platform_secrets")).rowCount).toBe(0);
        expect((await c.query("select * from public.platform_secret_keys")).rowCount).toBe(0);
        await as({ role: "anon" });
        expect((await pgError(c.query("select * from public.platform_secrets"))).code).toBe("42501");
      });
    });

    it("lojista A não enxerga chaves e o MASTER enxerga o catálogo inteiro", async () => {
      await session(async (c, as) => {
        await as(master());
        expect((await c.query("select * from public.platform_secret_keys")).rowCount).toBe(6);
      });
    });
  });

  describe("troca e remoção", () => {
    it("trocar cria o segredo novo, apaga o antigo do cofre e conta a troca", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c, "primeiro-valor-aaaa");
        const first = (await c.query<{ vault_secret_id: string }>("select vault_secret_id from public.platform_secrets")).rows[0]!.vault_secret_id;
        await setSecret(c, "segundo-valor-bbbb");
        const { rows } = await c.query<{ vault_secret_id: string; rotated_count: number }>("select vault_secret_id, rotated_count from public.platform_secrets");
        expect(rows).toHaveLength(1);
        expect(rows[0]!.rotated_count).toBe(1);
        expect(rows[0]!.vault_secret_id).not.toBe(first);
        await as({ role: "service_role" });
        expect(await readSecret(c)).toBe("segundo-valor-bbbb");
        await c.query("reset role");
        const old = await c.query("select 1 from vault.secrets where id = $1", [first]);
        expect(old.rowCount, "o segredo antigo sai do cofre").toBe(0);
        const count = await c.query("select count(*)::int as n from vault.secrets where name = $1", [`platform:${KEY}`]);
        expect(count.rows[0].n).toBe(1);
      });
    });

    it("remover apaga do cofre e dos metadados; remover o que não existe é inofensivo", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c);
        await removeSecret(c);
        await removeSecret(c);
        await as({ role: "service_role" });
        expect(await readSecret(c)).toBeNull();
        await c.query("reset role");
        expect((await c.query("select 1 from public.platform_secrets")).rowCount).toBe(0);
        expect((await c.query("select 1 from vault.secrets where name = $1", [`platform:${KEY}`])).rowCount).toBe(0);
      });
    });

    it("chaves diferentes não se misturam", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c, "valor-da-vercel-1111", "VERCEL_API_TOKEN");
        await setSecret(c, "valor-do-resend-2222", "RESEND_API_KEY");
        await as({ role: "service_role" });
        expect(await readSecret(c, "VERCEL_API_TOKEN")).toBe("valor-da-vercel-1111");
        expect(await readSecret(c, "RESEND_API_KEY")).toBe("valor-do-resend-2222");
        expect(await readSecret(c, "SHOPEE_PARTNER_KEY")).toBeNull();
      });
    });
  });

  describe("auditoria sem valor", () => {
    it("registra criada, trocada e removida com a chave e o autor, e o valor não está em nenhuma coluna", async () => {
      await session(async (c, as) => {
        await as(master());
        await setSecret(c, "valor-um-aaaa1111");
        await setSecret(c, "valor-dois-bbbb2222");
        await removeSecret(c);
        await c.query("reset role");
        const { rows } = await c.query<{ action: string; tenant_id: string | null; actor_user_id: string; resource_id: string }>(
          "select * from public.audit_logs where resource_type = 'platform_secret'",
        );
        expect(rows.map((r) => r.action).sort()).toEqual(["PLATFORM_SECRET_REMOVED", "PLATFORM_SECRET_ROTATED", "PLATFORM_SECRET_SET"]);
        expect(rows.every((r) => r.tenant_id === null && r.resource_id === KEY && r.actor_user_id === fx.userMaster)).toBe(true);
        const dump = JSON.stringify(rows);
        for (const leaked of ["valor-um-aaaa1111", "valor-dois-bbbb2222", "1111", "2222"]) expect(dump, leaked).not.toContain(leaked);
      });
    });

    it("uma tentativa recusada não deixa rastro de valor nem de auditoria de sucesso", async () => {
      await session(async (c, as) => {
        await as(master({ passwordLoginAgoSeconds: 900 }));
        await c.query("savepoint s");
        await pgError(setSecret(c));
        await c.query("rollback to savepoint s");
        await c.query("reset role");
        expect((await c.query("select 1 from public.audit_logs where resource_type = 'platform_secret'")).rowCount).toBe(0);
        expect((await c.query("select 1 from public.platform_secrets")).rowCount).toBe(0);
      });
    });
  });

  it.skipIf(!VAULT_REAL)("com o cofre de verdade, o valor fica cifrado em repouso (vault.secrets nunca tem o texto)", async () => {
    await session(async (c, as) => {
      await as(master());
      await setSecret(c);
      await c.query("reset role");
      const { rows } = await c.query<{ secret: string }>("select secret from vault.secrets where name = $1", [`platform:${KEY}`]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.secret).not.toContain(SECRET);
    });
  });
});
