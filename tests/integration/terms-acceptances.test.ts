/**
 * JON-222 visual 5 C: registro do aceite dos termos (terms_acceptances).
 *
 * Só o servidor (service_role) grava; o dono lê só as próprias linhas;
 * ninguém altera nem apaga, nem o superusuário pelo SQL comum (o trigger
 * recusa); a mesma versão não entra duas vezes; só conta, documento,
 * versão, hora e origem (sem IP nem navegador); aceite até 26 h antes.
 */
import { describe, expect, it, beforeAll } from "vitest";

import { asActor, withSuperuser } from "./helpers/db";
import { buildFixtures, type Fixtures } from "./helpers/fixtures";

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Aceite dos termos (JON-222 visual 5 C)", () => {
  let fx: Fixtures;
  beforeAll(async () => {
    fx = await buildFixtures();
  });

  const insertAs = (actor: Parameters<typeof asActor>[0], userId: string, extra: Partial<Record<string, string | null>> = {}) =>
    asActor(actor, (c) =>
      c.query(
        `insert into public.terms_acceptances (user_id, document, version, accepted_at, source)
         values ($1, $2, $3, now() - $5::interval, $4)`,
        [userId, extra.document ?? "terms", extra.version ?? "2026-09-30", extra.source ?? "signup_account", extra.age ?? "1 minute"],
      ),
    { commit: true });

  it("service_role grava; o dono lê só as próprias linhas; outra conta não vê", async () => {
    await insertAs({ role: "service_role" }, fx.userAOwner);
    await insertAs({ role: "service_role" }, fx.userAOwner, { document: "privacy" });
    const own = await asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query("select document from public.terms_acceptances order by document"));
    expect(own.rows.map((r) => r.document)).toEqual(["privacy", "terms"]);
    const other = await asActor({ role: "authenticated", userId: fx.userBOwner }, (c) => c.query("select 1 from public.terms_acceptances where user_id = $1", [fx.userAOwner]));
    expect(other.rowCount).toBe(0);
    const anon = asActor({ role: "anon" }, (c) => c.query("select 1 from public.terms_acceptances"));
    await expect(anon).rejects.toMatchObject({ code: "42501" });
  });

  it("lojista e visitante não gravam (nem em nome próprio)", async () => {
    await expect(insertAs({ role: "authenticated", userId: fx.userBOwner }, fx.userBOwner)).rejects.toMatchObject({ code: "42501" });
    await expect(insertAs({ role: "anon" }, fx.userBOwner)).rejects.toMatchObject({ code: "42501" });
  });

  it("só inclusão: ninguém altera nem apaga, nem o superusuário pelo SQL comum", async () => {
    await expect(asActor({ role: "service_role" }, (c) => c.query("update public.terms_acceptances set source = 'store_details_form' where user_id = $1", [fx.userAOwner]))).rejects.toMatchObject({ code: "42501" });
    await expect(asActor({ role: "service_role" }, (c) => c.query("delete from public.terms_acceptances where user_id = $1", [fx.userAOwner]))).rejects.toMatchObject({ code: "42501" });
    await expect(asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query("delete from public.terms_acceptances where user_id = $1", [fx.userAOwner]))).rejects.toMatchObject({ code: "42501" });
    await expect(withSuperuser((c) => c.query("delete from public.terms_acceptances where user_id = $1", [fx.userAOwner]))).rejects.toThrow(/insert-only/);
    await expect(withSuperuser((c) => c.query("update public.terms_acceptances set version = '2026-01-01' where user_id = $1", [fx.userAOwner]))).rejects.toThrow(/insert-only/);
  });

  it("a mesma versão não entra duas vezes; ON CONFLICT DO NOTHING mantém a primeira", async () => {
    await expect(insertAs({ role: "service_role" }, fx.userAOwner)).rejects.toMatchObject({ code: "23505" });
    await asActor({ role: "service_role" }, (c) =>
      c.query(
        `insert into public.terms_acceptances (user_id, document, version, accepted_at, source)
         values ($1, 'terms', '2026-09-30', now(), 'store_details_form') on conflict (user_id, document, version) do nothing`,
        [fx.userAOwner],
      ),
    { commit: true });
    const { rows } = await withSuperuser((c) => c.query("select source from public.terms_acceptances where user_id = $1 and document = 'terms'", [fx.userAOwner]));
    expect(rows).toEqual([{ source: "signup_account" }]);
  });

  it("colunas: só conta, documento, versão, horas e origem (nada de IP ou navegador)", async () => {
    const { rows } = await withSuperuser((c) =>
      c.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = 'terms_acceptances' order by column_name"),
    );
    expect(rows.map((r) => r.column_name)).toEqual(["accepted_at", "document", "id", "recorded_at", "source", "user_id", "version"]);
  });

  it("aceite até 26 h antes do registro (24 h da prova + 1 h do envelope, com folga); mais antigo é recusado", async () => {
    await insertAs({ role: "service_role" }, fx.userBOwner, { version: "2026-03-01", age: "25 hours 50 minutes" });
    await expect(insertAs({ role: "service_role" }, fx.userBOwner, { version: "2026-03-02", age: "26 hours 1 minute" })).rejects.toMatchObject({ code: "23514" });
  });

  it("recusa documento, versão ou origem desconhecidos e aceite no futuro", async () => {
    const bad = [
      { document: "cookies" },
      { version: "v2" },
      { source: "imported" },
    ];
    for (const extra of bad) await expect(insertAs({ role: "service_role" }, fx.userBOwner, extra)).rejects.toMatchObject({ code: "23514" });
    await expect(asActor({ role: "service_role" }, (c) =>
      c.query(`insert into public.terms_acceptances (user_id, document, version, accepted_at, source) values ($1, 'terms', '2026-09-30', now() + interval '1 hour', 'signup_account')`, [fx.userBOwner]),
    )).rejects.toMatchObject({ code: "23514" });
  });
});
