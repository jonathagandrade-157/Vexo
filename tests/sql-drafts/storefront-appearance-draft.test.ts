/**
 * JON-266 parte E — rascunho `supabase/migrations/20270102134000_storefront_appearance.sql` exercitado num banco descartável.
 *
 * O rascunho NÃO está em supabase/migrations/: cada teste abre uma transação, aplica o arquivo como superusuário, age como
 * `authenticated` / `anon` (o mesmo `SET ROLE` do PostgREST) e desfaz tudo no fim. Nada persiste e o banco continua sendo
 * "só as migrations" para os outros arquivos.
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { expectPgError, pool, holdDraftDdl } from "../integration/helpers/db";
import { buildFixtures, type Fixtures } from "../integration/helpers/fixtures";

const DRAFT = readFileSync("supabase/migrations/20270102134000_storefront_appearance.sql", "utf8");
const NEW_TEMPLATES = ["casa", "infantil", "pets", "joias", "produto_unico", "atacado"];

type Actor = { role: "authenticated"; userId: string } | { role: "anon" } | { role: "service_role" };

/** Transação desfeita no fim: `draft` aplica o rascunho antes; `as` troca o papel como o PostgREST faz. */
async function session<T>(fn: (c: PoolClient, as: (actor: Actor) => Promise<void>) => Promise<T>, options: { draft?: boolean } = { draft: true }): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
    if (options.draft !== false) await client.query(DRAFT);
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

async function check(promise: Promise<unknown>, constraint: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string; constraint?: string };
  expect(err.code, err.message).toBe("23514");
  expect(err.constraint).toBe(constraint);
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Parte E: modelo casa e appearance_settings (rascunho)", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let releaseDdl: () => Promise<void>;

  beforeAll(async () => {
    releaseDdl = await holdDraftDdl();
    fx = await buildFixtures();
  });
  afterAll(async () => {
    await releaseDdl();
    await pool.end();
  });

  const setTemplate = (c: PoolClient, id: string, template: string) => c.query("update public.tenants set storefront_template = $2 where id = $1", [id, template]);
  const setSettings = (c: PoolClient, id: string, settings: unknown) => c.query("update public.tenants set appearance_settings = $2::jsonb where id = $1", [id, JSON.stringify(settings)]);

  describe("modelos", () => {
    it("com a regra antiga (os 8 ids de antes da migration), `casa` é recusada (o teste não é vácuo)", async () => {
      await session(async (c) => {
        // A migration já está no banco de teste; dentro da transação (desfeita) a regra volta ao que a produção tem hoje.
        await c.query("alter table public.tenants drop constraint tenants_storefront_template_check");
        await c.query(`alter table public.tenants add constraint tenants_storefront_template_check
          check (storefront_template in ('commerce', 'premium', 'minimal', 'editorial', 'fashion', 'mercado', 'tecnologia', 'beleza'))`);
        await check(setTemplate(c, fx.tenantA, "casa"), "tenants_storefront_template_check");
      }, { draft: false });
    });

    it("com o rascunho, casa e os outros 5 ids da C-2 passam; id desconhecido continua recusado; os 8 antigos seguem valendo", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        for (const template of [...NEW_TEMPLATES, "commerce", "premium", "minimal", "editorial", "fashion", "mercado", "tecnologia", "beleza"]) {
          await c.query("savepoint s");
          const r = await setTemplate(c, fx.tenantA, template);
          expect(r.rowCount, template).toBe(1);
          await c.query("release savepoint s");
        }
        await c.query("savepoint bad");
        await check(setTemplate(c, fx.tenantA, "casaa"), "tenants_storefront_template_check");
        await c.query("rollback to savepoint bad");
      });
    });

    it("idempotente: aplicar duas vezes não quebra e a regra continua valendo", async () => {
      await session(async (c) => {
        await c.query(DRAFT);
        await c.query("savepoint s");
        await check(setTemplate(c, fx.tenantA, "nao_existe"), "tenants_storefront_template_check");
        await c.query("rollback to savepoint s");
        const { rows } = await c.query<{ convalidated: boolean }>("select convalidated from pg_constraint where conname in ('tenants_storefront_template_check', 'tenants_appearance_settings_valid')");
        expect(rows).toHaveLength(2);
        expect(rows.every((r) => r.convalidated)).toBe(true);
      });
    });
  });

  describe("appearance_settings: o que o banco aceita", () => {
    it("toda loja existente nasce com `{}` (tudo no padrão do modelo)", async () => {
      await session(async (c) => {
        const { rows } = await c.query<{ appearance_settings: unknown }>("select appearance_settings from public.tenants where id in ($1, $2)", [fx.tenantA, fx.tenantB]);
        expect(rows.map((r) => r.appearance_settings)).toEqual([{}, {}]);
      });
    });

    it("aceita objeto completo, parcial e vazio, com os três formatos de cartão e todas as opções", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        const valid = [
          {},
          { font_pair: "classica" },
          { font_pair: "padrao", card_format: "1:1", corners: "reto", density: "compacta", header_style: "classico" },
          { font_pair: "moderna", card_format: "3:4", corners: "suave", density: "confortavel", header_style: "centralizado" },
          { font_pair: "elegante", card_format: "4:5", corners: "redondo", density: "espacosa", header_style: "minimo" },
        ];
        for (const settings of valid) {
          const r = await setSettings(c, fx.tenantA, settings);
          expect(r.rowCount, JSON.stringify(settings)).toBe(1);
        }
        const { rows } = await c.query<{ appearance_settings: unknown }>("select appearance_settings from public.tenants where id = $1", [fx.tenantA]);
        expect(rows[0]?.appearance_settings).toEqual(valid.at(-1));
      });
    });

    const invalid: Array<[string, unknown]> = [
      ["chave desconhecida", { font_pair: "padrao", cor_favorita: "azul" }],
      ["valor fora da lista (fonte)", { font_pair: "comic" }],
      ["valor fora da lista (formato 16:9)", { card_format: "16:9" }],
      ["valor fora da lista (cantos)", { corners: "pontudo" }],
      ["valor fora da lista (densidade)", { density: "gigante" }],
      ["valor fora da lista (cabeçalho)", { header_style: "flutuante" }],
      ["caixa diferente (Padrao)", { font_pair: "Padrao" }],
      ["número no lugar do texto", { corners: 1 }],
      ["booleano", { density: true }],
      ["null explícito", { font_pair: null }],
      ["objeto aninhado", { font_pair: { id: "padrao" } }],
      ["lista no lugar do texto", { font_pair: ["padrao"] }],
      ["array na raiz", ["padrao"]],
      ["texto na raiz", "padrao"],
      ["null na raiz", null],
      ["número na raiz", 7],
      ["passa de 512 bytes (chave desconhecida comprida)", { x: "y".repeat(600) }],
    ];
    it.each(invalid)("recusa: %s", async (_name, settings) => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        await check(setSettings(c, fx.tenantA, settings), "tenants_appearance_settings_valid");
      });
    });

    it("recusa também na criação da loja (insert), não só no update", async () => {
      await session(async (c) => {
        await check(
          c.query("insert into public.tenants (name, slug, created_by, appearance_settings) values ('Loja X', $1, $2, '{\"corners\": \"quadrado\"}'::jsonb)", [`draft-${Date.now()}`, fx.userAOwner]),
          "tenants_appearance_settings_valid",
        );
      });
    });
  });

  describe("quem lê e quem grava", () => {
    it("anon lê appearance_settings de loja ativa (a vitrine) e continua sem ler PIX; anon não grava", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        await setSettings(c, fx.tenantA, { corners: "redondo", card_format: "4:5" });
        await as({ role: "anon" });
        const { rows } = await c.query<{ appearance_settings: unknown }>("select appearance_settings from public.tenants where id = $1", [fx.tenantA]);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.appearance_settings).toEqual({ corners: "redondo", card_format: "4:5" });

        await c.query("savepoint pix");
        const err = (await expectPgError(c.query("select pix_key from public.tenants limit 1"))) as Error & { code?: string };
        expect(err.code).toBe("42501");
        await c.query("rollback to savepoint pix");

        const write = (await expectPgError(c.query("update public.tenants set appearance_settings = '{}'::jsonb where id = $1", [fx.tenantA]))) as Error & { code?: string };
        expect(write.code).toBe("42501");
      });
    });

    it("o GRANT de colunas do anon ganha só appearance_settings (PIX, endereço e dono continuam fora)", async () => {
      await session(async (c, as) => {
        await as({ role: "anon" });
        const { rows } = await c.query<{ column_name: string }>("select column_name from information_schema.column_privileges where table_schema = 'public' and table_name = 'tenants' and grantee = 'anon' and privilege_type = 'SELECT' and column_name = 'appearance_settings'");
        expect(rows).toHaveLength(1);
        const others = await c.query<{ column_name: string }>("select column_name from information_schema.column_privileges where table_schema = 'public' and table_name = 'tenants' and grantee = 'anon' and privilege_type = 'SELECT' and column_name in ('pix_key', 'pix_recipient_name', 'created_by', 'address_street')");
        expect(others.rows).toEqual([]);
      });
    });

    it("dono da loja A grava na A; dono da B e quem não é de nenhuma loja não conseguem gravar na A", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await setSettings(c, fx.tenantA, { density: "compacta" })).rowCount).toBe(1);
        for (const userId of [fx.userBOwner, fx.userOutsider]) {
          await as({ role: "authenticated", userId });
          expect((await setSettings(c, fx.tenantA, { density: "espacosa" })).rowCount, userId).toBe(0);
        }
        await as({ role: "service_role" });
        const { rows } = await c.query<{ appearance_settings: unknown }>("select appearance_settings from public.tenants where id = $1", [fx.tenantA]);
        expect(rows[0]?.appearance_settings).toEqual({ density: "compacta" });
      });
    });
  });

  describe("auditoria", () => {
    const events = async (c: PoolClient) => {
      await c.query("reset role");
      const { rows } = await c.query<{ action: string; before: { appearance_settings: unknown }; after: { appearance_settings: unknown }; actor_user_id: string | null }>(
        "select action, before, after, actor_user_id from public.audit_logs where tenant_id = $1 and action = 'TENANT_APPEARANCE_SETTINGS_UPDATED'",
        [fx.tenantA],
      );
      return rows;
    };

    it("registra antes e depois, com o autor, só quando o valor muda", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        await setSettings(c, fx.tenantA, { font_pair: "classica" });
        await setSettings(c, fx.tenantA, { font_pair: "classica" }); // igual: sem evento
        await c.query("update public.tenants set description = 'outra descrição' where id = $1", [fx.tenantA]); // outra coluna: sem evento de aparência
        await setSettings(c, fx.tenantA, { font_pair: "moderna", corners: "reto" });
        const rows = await events(c);
        expect(rows).toHaveLength(2);
        // As linhas de uma mesma transação têm o mesmo created_at (now()), então a ordem não é garantida: procura por conteúdo.
        const first = rows.find((r) => isDeepStrictEqual(r.after.appearance_settings, { font_pair: "classica" }));
        const second = rows.find((r) => isDeepStrictEqual(r.after.appearance_settings, { font_pair: "moderna", corners: "reto" }));
        expect(first).toMatchObject({ before: { appearance_settings: {} }, actor_user_id: fx.userAOwner });
        expect(second).toMatchObject({ before: { appearance_settings: { font_pair: "classica" } }, actor_user_id: fx.userAOwner });
      });
    });

    it("trocar o modelo junto continua gerando o evento de aparência que já existia", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        await c.query("update public.tenants set storefront_template = 'casa', appearance_settings = $2::jsonb where id = $1", [fx.tenantA, JSON.stringify({ density: "compacta" })]);
        await c.query("reset role");
        const { rows } = await c.query<{ action: string }>("select action from public.audit_logs where tenant_id = $1 and action in ('TENANT_APPEARANCE_UPDATED', 'TENANT_APPEARANCE_SETTINGS_UPDATED') order by action", [fx.tenantA]);
        expect(rows.map((r) => r.action)).toEqual(["TENANT_APPEARANCE_SETTINGS_UPDATED", "TENANT_APPEARANCE_UPDATED"]);
      });
    });
  });
});
