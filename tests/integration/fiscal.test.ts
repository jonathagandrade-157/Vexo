/**
 * Fiscal e exportações contábeis (JON-190) — emissor SIMULADO.
 *
 * Aceite: rejeição e correção; resposta perdida após envio e reconsulta sem
 * emissão duplicada; exportação por competência; isolamento entre lojas.
 * Também: devolução ligada ao documento original, cancelamento, contador com
 * acesso restrito e trava de homologação sem decisão fiscal.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);
const VALID_CPF = "52998224725";
const INVALID_CPF = "52998224724";
const VALID_CNPJ = "11222333000181";

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
}

type Doc = { id: string; status: string; number: number; series: number; access_key: string; attempts: number; protocol: string | null; model: string; kind: string; rejection_code: string | null };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Fiscal: emissor simulado, contador e exportação", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let ownerId: string;
  let managerId: string;
  let accountantId: string;
  let book: string;
  let session: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const owner = <T,>(sql: string, params: unknown[] = []) => as<T>(ownerId, sql, params);

  const sell = async () =>
    (
      await owner<{ r: { saleNumber: string } }>("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 50) as r", [
        tenantId,
        session,
        randomUUID(),
        JSON.stringify([{ product_id: book, quantity: 1 }]),
      ])
    ).rows[0]!.r.saleNumber;
  const prepare = async (source: string, ref: string, doc: string | null = null) =>
    (await owner<{ r: { status: string; document: Doc } }>("select public.fiscal_prepare_document($1, $2, $3, $4, null) as r", [tenantId, source, ref, doc])).rows[0]!.r;
  const begin = async (id: string) => (await owner<{ r: { status: string; attempt: number } }>("select public.fiscal_begin_attempt($1, $2) as r", [tenantId, id])).rows[0]!.r;
  const simulate = async (op: string, key: string) => (await owner<{ r: Record<string, unknown> }>("select public.fiscal_simulator($1, $2, $3, '{}'::jsonb) as r", [tenantId, op, key])).rows[0]!.r;
  const record = async (id: string, attempt: number, via: string, outcome: unknown) =>
    (await owner<{ r: { status: string; document: Doc } }>("select public.fiscal_record_outcome($1, $2, $3, $4, $5::jsonb) as r", [tenantId, id, attempt, via, JSON.stringify(outcome)])).rows[0]!.r;
  /** O que a action do painel faz: abre tentativa, chama o emissor e registra. */
  async function send(doc: Doc) {
    const b = await begin(doc.id);
    const answer = await simulate("submit", doc.access_key);
    const outcome = answer.status === "lost" ? { status: "no_response", message: "timeout" } : answer;
    return { attempt: b.attempt, answer, result: await record(doc.id, b.attempt, "send", outcome) };
  }
  const registry = async (key: string) =>
    (await withSuperuser((c) => c.query<{ received_count: number; status: string }>("select received_count, status from public.fiscal_simulator_registry where access_key = $1", [key]))).rows;

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const mk = async (label: string) => (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`${label}-fiscal-${runId}@fixtures.test`])).rows[0]!.id;
      ownerId = await mk("owner");
      managerId = await mk("manager");
      accountantId = await mk("contador");
      tenantId = (
        await c.query<{ id: string }>("insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ('Loja fiscal', $1, $2, 'active', now()) returning id", [`fiscal-${runId}`, ownerId])
      ).rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [tenantId, ownerId, fx.roleIds.OWNER, managerId, fx.roleIds.MANAGER]);
      await giveUnlimitedPlan(c, [tenantId]);
      book = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Livro', 'livro', 50, 'active') returning id", [tenantId])).rows[0]!.id;
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 50)", [tenantId, book]);
    });
    session = (await owner<{ id: string }>("select public.pos_open_cash_session($1, 0) as id", [tenantId])).rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("rejeição por CPF inválido, correção e reenvio com o mesmo número", async () => {
    const sale = await sell();
    const prepared = await prepare("pos_sale", sale, INVALID_CPF);
    expect(prepared.status).toBe("applied");
    const doc = prepared.document;
    expect([doc.kind, doc.model, doc.status, doc.access_key.length]).toEqual(["nfce", "65", "draft", 44]);
    // Preparar de novo devolve o mesmo documento (número não é reservado duas vezes).
    expect((await prepare("pos_sale", sale, INVALID_CPF)).document.id).toBe(doc.id);

    const first = await send(doc);
    expect(first.result.document).toMatchObject({ status: "rejected", rejection_code: "SIM-207" });
    await expectCode(owner("select public.fiscal_begin_attempt($1, $2)", [tenantId, doc.id]), "P0001"); // corrigir antes
    await owner("select public.fiscal_correct_document($1, $2, $3, 'Cliente Teste')", [tenantId, doc.id, VALID_CPF]);
    const second = await send(doc);
    expect(second.result.document).toMatchObject({ status: "authorized", number: doc.number, access_key: doc.access_key, attempts: 2 });
    expect(await registry(doc.access_key)).toEqual([{ received_count: 1, status: "authorized" }]);
  });

  it("resposta perdida após envio: reconsulta sem emissão duplicada", async () => {
    await owner("select public.fiscal_save_settings($1, 'SP', 'Venda ao consumidor', 'A definir', null, 'pending', null, true)", [tenantId]);
    const doc = (await prepare("pos_sale", await sell())).document;
    const lost = await send(doc);
    expect(lost.answer).toEqual({ status: "lost" });
    expect(lost.result.document.status).toBe("sending");
    // O emissor recebeu e autorizou, mas o VEXO não sabe.
    expect(await registry(doc.access_key)).toEqual([{ received_count: 1, status: "authorized" }]);
    // Reenviar direto é proibido: precisa reconsultar.
    await expectCode(owner("select public.fiscal_begin_attempt($1, $2)", [tenantId, doc.id]), "P0001");
    const answer = await simulate("query", doc.access_key);
    const after = await record(doc.id, lost.attempt, "query", answer);
    expect(after.document).toMatchObject({ status: "authorized", attempts: 1 });
    // Resposta atrasada da tentativa antiga é ignorada; novo envio não cria nada.
    expect((await record(doc.id, lost.attempt, "send", { status: "rejected", code: "X", message: "atrasada" })).status).toBe("ignored");
    expect((await begin(doc.id)).status).toBe("duplicate");
    // Mesmo que alguém reenvie a mesma chave ao emissor, ele responde duplicidade.
    expect(await simulate("submit", doc.access_key)).toMatchObject({ status: "authorized", duplicate: true, protocol: after.document.protocol });
    expect((await registry(doc.access_key)).length).toBe(1);
    const { rows } = await withSuperuser((c) => c.query<{ kind: string }>("select kind from public.fiscal_document_events where document_id = $1 order by created_at", [doc.id]));
    expect(rows.map((r) => r.kind)).toEqual(["prepared", "sent", "no_response", "queried"]);
  });

  it("devolução ligada à NFC-e original; NF-e sem destinatário é rejeitada e corrigida; cancelamento", async () => {
    const sale = await sell();
    const original = (await prepare("pos_sale", sale)).document;
    // Devolução antes da NFC-e autorizada: bloqueada.
    const found = (await owner<{ r: { sale_id: string; items: Array<{ sale_item_id: string }> } }>("select public.after_sales_find_sale($1, $2) as r", [tenantId, sale])).rows[0]!.r;
    const opened = (
      await owner<{ r: { case: { protocol: string } } }>("select public.after_sales_open_case($1, $2, $3, 'return', 'Defeito', 'Cliente', $4::jsonb, '[]'::jsonb) as r", [
        tenantId,
        `case-${runId}`,
        found.sale_id,
        JSON.stringify([{ sale_item_id: found.items[0]!.sale_item_id, quantity: 1 }]),
      ])
    ).rows[0]!.r;
    const protocol = (opened as unknown as { case?: { protocol: string }; protocol?: string }).case?.protocol ?? (opened as unknown as { protocol: string }).protocol;
    await expectCode(owner("select public.fiscal_prepare_document($1, 'after_sales', $2, null, null)", [tenantId, protocol]), "P0001");
    await send(original);

    const ret = (await prepare("after_sales", protocol)).document;
    expect([ret.kind, ret.model]).toEqual(["nfe_return", "55"]);
    const { rows: rel } = await withSuperuser((c) => c.query<{ related_document_id: string }>("select related_document_id from public.fiscal_documents where id = $1", [ret.id]));
    expect(rel[0]!.related_document_id).toBe(original.id);
    expect((await send(ret)).result.document).toMatchObject({ status: "rejected", rejection_code: "SIM-225" });
    await owner("select public.fiscal_correct_document($1, $2, $3, 'Empresa Cliente')", [tenantId, ret.id, VALID_CNPJ]);
    expect((await send(ret)).result.document.status).toBe("authorized");

    // Cancelamento: justificativa curta recusada; depois cancela e a venda pode receber nova nota.
    await expectCode(owner("select public.fiscal_record_cancel($1, $2, 'curta', 'X')", [tenantId, ret.id]), "22023");
    const cancel = await simulate("cancel", ret.access_key);
    expect(cancel.status).toBe("cancelled");
    await owner("select public.fiscal_record_cancel($1, $2, 'Devolução registrada em duplicidade', $3)", [tenantId, ret.id, cancel.protocol]);
    expect((await registry(ret.access_key))[0]!.status).toBe("cancelled");
    const again = (await prepare("after_sales", protocol, VALID_CNPJ)).document;
    expect(again.number).toBe(ret.number + 1);
  });

  it("exportação por competência, contador restrito e isolamento entre lojas", async () => {
    const competence = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 7) + "-01";
    type Row = { kind: string; status: string; recipient_document: string | null; environment: string; related_access_key: string | null };
    const exported = (await owner<Row>("select * from public.fiscal_export($1, $2)", [tenantId, competence])).rows;
    expect(exported.length).toBe(4); // 3 NFC-e autorizadas + devolução cancelada; a nova devolução em rascunho fica fora
    expect(exported.every((r) => r.environment === "simulated")).toBe(true);
    expect(exported.find((r) => r.recipient_document)?.recipient_document).toMatch(/^\*+\d{4}$/);
    expect(exported.some((r) => r.kind === "nfe_return" && r.related_access_key)).toBe(true);
    expect((await owner<Row>("select * from public.fiscal_export($1, '2001-01-01')", [tenantId])).rows).toHaveLength(0);

    // Gerente exporta, mas não emite.
    expect((await as<Row>(managerId, "select * from public.fiscal_export($1, $2)", [tenantId, competence])).rows.length).toBe(4);
    await expectCode(as(managerId, "select public.fiscal_prepare_document($1, 'pos_sale', 'X', null, null)", [tenantId]), "42501");

    // Contador: sem concessão nada; com concessão só exporta (não vê tabelas nem emite).
    await expectCode(as(accountantId, "select * from public.fiscal_export($1, $2)", [tenantId, competence]), "42501");
    await expectCode(owner("select public.fiscal_grant_accountant($1, 'ninguem-" + runId + "@fixtures.test', 30)", [tenantId]), "P0002");
    const grant = (await owner<{ r: { grant_id: string } }>("select public.fiscal_grant_accountant($1, $2, 30) as r", [tenantId, `contador-fiscal-${runId}@fixtures.test`])).rows[0]!.r;
    expect((await as<{ store_name: string }>(accountantId, "select * from public.fiscal_accountant_stores()")).rows.map((r) => r.store_name)).toEqual(["Loja fiscal"]);
    expect((await as<Row>(accountantId, "select * from public.fiscal_export($1, $2)", [tenantId, competence])).rows.length).toBe(4);
    expect((await as(accountantId, "select id from public.fiscal_documents where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    await expectCode(as(accountantId, "select public.fiscal_prepare_document($1, 'pos_sale', 'X', null, null)", [tenantId]), "42501");
    // Outra loja não exporta, não vê e não usa o simulador desta.
    await expectCode(as(fx.userBOwner, "select * from public.fiscal_export($1, $2)", [tenantId, competence]), "42501");
    expect((await as(fx.userBOwner, "select id from public.fiscal_documents where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    await expectCode(as(fx.userBOwner, "select public.fiscal_simulator($1, 'query', '1', '{}'::jsonb)", [tenantId]), "42501");
    await expectCode(asActor({ role: "anon" }, (c) => c.query("select * from public.fiscal_export($1, $2)", [tenantId, competence])), "42501");
    // Revogado: acabou o acesso.
    await owner("select public.fiscal_revoke_accountant($1, $2)", [tenantId, grant.grant_id]);
    await expectCode(as(accountantId, "select * from public.fiscal_export($1, $2)", [tenantId, competence]), "42501");
  });

  it("credencial só por referência e homologação travada sem decisão fiscal", async () => {
    await expectCode(owner("select public.fiscal_save_settings($1, 'SP', 'Venda', null, '-----BEGIN PRIVATE KEY-----', 'pending', null, false)", [tenantId]), "23514");
    await owner("select public.fiscal_save_settings($1, 'SP', 'Venda', 'Emissor X', 'vault:fiscal/loja-a/a1', 'pending', null, false)", [tenantId]);
    await expectCode(withSuperuser((c) => c.query("update public.fiscal_settings set environment = 'homologation' where tenant_id = $1", [tenantId])), "23514");
    await expectCode(withSuperuser((c) => c.query("update public.fiscal_settings set environment = 'homologation', decision_status = 'confirmed' where tenant_id = $1", [tenantId])), "23514");
    await expectCode(owner("select public.fiscal_save_settings($1, 'XX', null, null, null, 'pending', null, false)", [tenantId]), "22023");
    // UF vazia é "não informada", não inválida.
    await owner("select public.fiscal_save_settings($1, '', null, null, null, 'pending', null, false)", [tenantId]);
  });
});
