/**
 * D17.3.1 — fundação de dados do desafio de verificação de domínio
 * (migration 20260817220101, `lib/security/domain-challenge.ts`).
 *
 * Cobre só as garantias de BANCO introduzidas por esta etapa — geração,
 * hash e comparação do challenge já são testados em
 * tests/unit/domain-challenge.test.ts. Nenhuma consulta DNS real, nenhuma
 * Server Action, nenhuma transição de status é exercida aqui (não existem
 * ainda — D17.3.2).
 */
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, type Fixtures } from "./helpers/fixtures";

const MIGRATION = "supabase/migrations/20260904200125_20260817220101_tenant_domains_verification_challenge.sql";

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("tenant_domains — fundação do desafio de verificação (D17.3.1)", () => {
  let fx: Fixtures;
  // Domínios no formato anterior a esta migration (D17.2: só pending, sem campos de verificação),
  // gravados de verdade para os tenants únicos deste arquivo. A contagem de "active" olha só para
  // eles: outros arquivos podem criar e apagar um domínio active em paralelo na mesma tabela.
  let ownDomainIds: string[] = [];

  beforeAll(async () => {
    fx = await buildFixtures();
    const { rows } = await withSuperuser((c) =>
      c.query<{ id: string }>(
        `insert into public.tenant_domains (tenant_id, domain, domain_type, is_primary, status)
         values ($1, $3, 'custom', true, 'pending'), ($1, $4, 'custom', false, 'pending'), ($2, $5, 'custom', false, 'pending')
         returning id`,
        [fx.tenantA, fx.tenantB, `pre-a1-${fx.tenantA}.example.com`, `pre-a2-${fx.tenantA}.example.com`, `pre-b1-${fx.tenantB}.example.com`],
      ),
    );
    ownDomainIds = rows.map((r) => r.id);
  });

  afterAll(async () => {
    if (ownDomainIds.length > 0) {
      await withSuperuser((c) => c.query("delete from public.tenant_domains where id = any($1::uuid[])", [ownDomainIds]));
    }
    await pool.end();
  });

  it("verification_method aceita 'dns_txt'", async () => {
    const domain = `verif-metodo-ok-${fx.tenantA}.example.com`;
    const result = await asActor(
      { role: "service_role" },
      (c) =>
        c.query(
          "insert into public.tenant_domains (tenant_id, domain, domain_type, status, verification_method) values ($1, $2, 'custom', 'pending', 'dns_txt') returning verification_method",
          [fx.tenantA, domain],
        ),
      { commit: false },
    );
    expect(result.rows[0]).toMatchObject({ verification_method: "dns_txt" });
  });

  it("verification_method rejeita qualquer outro valor", async () => {
    const domain = `verif-metodo-invalido-${fx.tenantA}.example.com`;
    await expectPgError(
      asActor(
        { role: "service_role" },
        (c) =>
          c.query(
            "insert into public.tenant_domains (tenant_id, domain, domain_type, status, verification_method) values ($1, $2, 'custom', 'pending', 'http_file')",
            [fx.tenantA, domain],
          ),
        { commit: false },
      ),
    );
  });

  it("cadastro no formato do D17.2 continua criando o domínio como pending, com todos os campos de verificação NULL", async () => {
    const domain = `cadastro-d17-2-${fx.tenantA}.example.com`;
    const result = await asActor(
      { role: "service_role" },
      (c) =>
        c.query(
          `insert into public.tenant_domains (tenant_id, domain, domain_type, is_primary, status)
           values ($1, $2, 'custom', false, 'pending')
           returning status, verified_at, verification_method, verification_token_hash, verification_started_at, verification_expires_at, last_verification_at`,
          [fx.tenantA, domain],
        ),
      { commit: false },
    );
    expect(result.rows[0]).toMatchObject({
      status: "pending",
      verified_at: null,
      verification_method: null,
      verification_token_hash: null,
      verification_started_at: null,
      verification_expires_at: null,
      last_verification_at: null,
    });
  });

  it("preencher os campos de verificação não ativa o domínio sozinho — nenhum trigger/default desta migration muda status", async () => {
    const domain = `verif-campos-nao-ativam-${fx.tenantA}.example.com`;
    const result = await asActor(
      { role: "service_role" },
      (c) =>
        c.query(
          `insert into public.tenant_domains
             (tenant_id, domain, domain_type, status, verification_method, verification_token_hash, verification_started_at, verification_expires_at)
           values
             ($1, $2, 'custom', 'pending', 'dns_txt', repeat('a', 64), now(), now() + interval '72 hours')
           returning status`,
          [fx.tenantA, domain],
        ),
      { commit: false },
    );
    expect(result.rows[0]).toMatchObject({ status: "pending" });
  });

  it("nenhum domínio pré-existente foi ativado por esta migration", async () => {
    // 1. A migration só acrescenta colunas nulas e uma constraint: nenhum comando que mude o status
    //    de uma linha existente (update/insert/trigger/default em status).
    const sql = readFileSync(MIGRATION, "utf8")
      .replace(/--[^\n]*/g, "")
      .replace(/comment on column[\s\S]*?';/gi, "")
      .toLowerCase();
    expect(sql).toMatch(/alter table public\.tenant_domains/);
    expect(sql).not.toMatch(/\bupdate\b|\binsert\b|\btrigger\b|\bstatus\b/);

    // 2. Linhas gravadas no formato anterior continuam pending, com os campos novos nulos, e nenhum
    //    domínio dos tenants deste arquivo está active.
    const { rows } = await withSuperuser((c) =>
      c.query<{ status: string; verification_method: string | null; verification_token_hash: string | null; verified_at: string | null }>(
        "select status, verification_method, verification_token_hash, verified_at from public.tenant_domains where id = any($1::uuid[])",
        [ownDomainIds],
      ),
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toEqual({ status: "pending", verification_method: null, verification_token_hash: null, verified_at: null });
    }
    const active = await withSuperuser((c) =>
      c.query<{ n: number }>("select count(*)::int as n from public.tenant_domains where tenant_id = any($1::uuid[]) and status = 'active'", [
        [fx.tenantA, fx.tenantB],
      ]),
    );
    expect(active.rows[0]!.n).toBe(0);
  });

  it("RLS preservada: anon continua só enxergando domínios status='active', mesmo com as 5 colunas novas presentes", async () => {
    const activeDomain = `verif-rls-active-${fx.tenantA}.example.com`;
    const pendingDomain = `verif-rls-pending-${fx.tenantA}.example.com`;

    await withSuperuser((c) =>
      c.query(
        `insert into public.tenant_domains (tenant_id, domain, domain_type, status, verification_method, verification_token_hash)
         values
           ($1, $2, 'custom', 'active', 'dns_txt', repeat('b', 64)),
           ($1, $3, 'custom', 'pending', 'dns_txt', repeat('c', 64))`,
        [fx.tenantA, activeDomain, pendingDomain],
      ),
    );

    const result = await asActor({ role: "anon" }, (c) =>
      c.query("select domain from public.tenant_domains where domain in ($1, $2)", [activeDomain, pendingDomain]),
    );
    expect(result.rows.map((r: { domain: string }) => r.domain)).toEqual([activeDomain]);

    await withSuperuser((c) => c.query("delete from public.tenant_domains where domain in ($1, $2)", [activeDomain, pendingDomain]));
  });

  // D18.2 (migration 20260817220104) adicionou policies de INSERT/UPDATE/
  // DELETE para `authenticated` escopadas por `settings.update` — um
  // OWNER autenticado agora consegue inserir diretamente. Cobertura
  // completa de permissão/isolamento entre tenants para `authenticated`
  // vive em tests/integration/tenant-domains-rls-authenticated.test.ts.
  it("authenticated OWNER do tenant (com settings.update) consegue inserir tenant_domains diretamente desde D18.2", async () => {
    const domain = `verif-authenticated-allowed-${fx.tenantA}.example.com`;
    const result = await asActor(
      { role: "authenticated", userId: fx.userAOwner },
      (c) =>
        c.query(
          "insert into public.tenant_domains (tenant_id, domain, domain_type, status, verification_method) values ($1, $2, 'custom', 'pending', 'dns_txt') returning domain",
          [fx.tenantA, domain],
        ),
      { commit: false },
    );
    expect(result.rows[0]).toMatchObject({ domain });
  });
});
