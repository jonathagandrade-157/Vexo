import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F-1a — lado do servidor da entrega própria por região, com o banco mockado: a volta ao comportamento antigo quando o rascunho
 * SQL não existe (PGRST202), a recusa por padrão quando a resposta falha, a zona mandando no preço, o pedido mínimo, e o cache
 * de CEP (só consulta a fonte pública quando o banco pede; nunca lança).
 */
vi.mock("server-only", () => ({}));

const rpc = vi.fn();
const adminRpc = vi.fn();
const upsert = vi.fn();
const tables: Record<string, { data: unknown }> = {};
vi.mock("@/lib/supabase/server", () => {
  const chain = (table: string) => {
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order"]) c[m] = () => c;
    c.maybeSingle = () => Promise.resolve(tables[table]);
    c.then = (resolve: (v: unknown) => unknown) => Promise.resolve(tables[table]).then(resolve);
    return c;
  };
  return {
    createSupabasePublicClient: () => ({ rpc, from: (t: string) => chain(t) }),
    createSupabaseServiceRoleClient: () => ({ rpc: adminRpc, from: () => ({ upsert }) }),
  };
});
const lookupCep = vi.fn();
vi.mock("@/lib/address/cep-lookup", () => ({ lookupCep: (cep: string) => lookupCep(cep) }));

import { ensureCepLookup, quoteOwnDelivery } from "@/features/shipping/own-delivery";
import { verifyShippingPriceFresh } from "@/features/shipping/checkout";
import { createFlatRateProvider } from "@/lib/shipping/flat-rate";

const TENANT = "11111111-1111-1111-1111-111111111111";
const ok = (over: Record<string, unknown> = {}) => ({ data: { status: "ok", zoneId: "z1", zoneName: "Centro", price: "8.50", estimatedDays: 1, free: false, missingForFree: "80.00", minOrder: null, belowMinimum: false, ...over }, error: null });

beforeEach(() => {
  rpc.mockReset();
  adminRpc.mockReset();
  upsert.mockReset();
  lookupCep.mockReset();
  for (const k of Object.keys(tables)) delete tables[k];
});

describe("quoteOwnDelivery", () => {
  it("função ausente (PGRST202 ou 42883): comportamento antigo", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    expect(await quoteOwnDelivery(TENANT, "01310100", 100)).toEqual({ status: "legacy" });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42883", message: "function does not exist" } });
    expect(await quoteOwnDelivery(TENANT, "01310100", 100)).toEqual({ status: "legacy" });
  });

  it("qualquer outra falha NÃO cai no preço antigo: a entrega própria deixa de ser oferecida", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "boom" } });
    expect(await quoteOwnDelivery(TENANT, "01310100", 100)).toEqual({ status: "disabled" });
    rpc.mockResolvedValueOnce({ data: { status: "algo-novo" }, error: null });
    expect(await quoteOwnDelivery(TENANT, "01310100", 100)).toEqual({ status: "disabled" });
    rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await quoteOwnDelivery(TENANT, "01310100", 100)).toEqual({ status: "disabled" });
  });

  it("zona atendida: números viram número, sem confiar em texto", async () => {
    rpc.mockResolvedValueOnce(ok());
    expect(await quoteOwnDelivery(TENANT, "01310100", 120)).toEqual({ status: "ok", zoneId: "z1", zoneName: "Centro", price: 8.5, estimatedDays: 1, free: false, missingForFree: 80, minOrder: null, belowMinimum: false });
    expect(rpc).toHaveBeenCalledWith("own_delivery_quote", { p_tenant_id: TENANT, p_zip: "01310100", p_subtotal: 120 });
  });

  it("fora da área e CEP inválido", async () => {
    rpc.mockResolvedValueOnce({ data: { status: "out_of_area" }, error: null });
    expect(await quoteOwnDelivery(TENANT, "99999999", 1)).toEqual({ status: "out_of_area" });
    rpc.mockResolvedValueOnce({ data: { status: "invalid_zip" }, error: null });
    expect(await quoteOwnDelivery(TENANT, "123", 1)).toEqual({ status: "invalid_zip" });
  });
});

describe("ensureCepLookup", () => {
  it("só consulta a fonte quando o banco pede e grava o que o SERVIDOR descobriu", async () => {
    adminRpc.mockResolvedValueOnce({ data: true, error: null });
    lookupCep.mockResolvedValueOnce({ street: "Av. Paulista", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" });
    await ensureCepLookup(TENANT, "01310100");
    expect(lookupCep).toHaveBeenCalledWith("01310100");
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ cep: "01310100", state: "SP", city: "São Paulo", neighborhood: "Bela Vista" }));
  });

  it("não precisa: nenhuma consulta externa", async () => {
    adminRpc.mockResolvedValueOnce({ data: false, error: null });
    await ensureCepLookup(TENANT, "01310100");
    expect(lookupCep).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("fonte sem resposta, função ausente ou erro inesperado: nunca lança e nada é gravado", async () => {
    adminRpc.mockResolvedValueOnce({ data: true, error: null });
    lookupCep.mockResolvedValueOnce(null);
    await expect(ensureCepLookup(TENANT, "01310100")).resolves.toBeUndefined();
    adminRpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "x" } });
    await expect(ensureCepLookup(TENANT, "01310100")).resolves.toBeUndefined();
    adminRpc.mockRejectedValueOnce(new Error("rede"));
    await expect(ensureCepLookup(TENANT, "01310100")).resolves.toBeUndefined();
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("verifyShippingPriceFresh — entrega própria", () => {
  const own = { data: { price: 5, type: "own_delivery" } };

  it("o preço que vale é o da zona, não o da modalidade; preço adulterado é recusado", async () => {
    tables.shipping_methods = own;
    rpc.mockResolvedValue(ok());
    expect(await verifyShippingPriceFresh(TENANT, "m1", 8.5, { zip: "01310-100", subtotal: 120 })).toEqual({ valid: true, type: "own_delivery" });
    expect(await verifyShippingPriceFresh(TENANT, "m1", 5, { zip: "01310100", subtotal: 120 })).toEqual({ valid: false });
    expect(await verifyShippingPriceFresh(TENANT, "m1", 0, { zip: "01310100", subtotal: 120 })).toEqual({ valid: false });
  });

  it("fora da área, abaixo do mínimo ou sem CEP: recusada", async () => {
    tables.shipping_methods = own;
    rpc.mockResolvedValueOnce({ data: { status: "out_of_area" }, error: null });
    expect(await verifyShippingPriceFresh(TENANT, "m1", 8.5, { zip: "99999999", subtotal: 120 })).toEqual({ valid: false });
    rpc.mockResolvedValueOnce(ok({ belowMinimum: true, minOrder: "200.00" }));
    expect(await verifyShippingPriceFresh(TENANT, "m1", 8.5, { zip: "01310100", subtotal: 10 })).toEqual({ valid: false });
    rpc.mockResolvedValueOnce({ data: { status: "invalid_zip" }, error: null });
    expect(await verifyShippingPriceFresh(TENANT, "m1", 8.5, undefined)).toEqual({ valid: false });
  });

  it("frete grátis pela zona: preço 0 esperado", async () => {
    tables.shipping_methods = own;
    rpc.mockResolvedValueOnce(ok({ price: "0", free: true, missingForFree: null }));
    expect(await verifyShippingPriceFresh(TENANT, "m1", 0, { zip: "01310100", subtotal: 300 })).toEqual({ valid: true, type: "own_delivery" });
  });

  it("sem o rascunho no banco: vale o preço da modalidade, como antes", async () => {
    tables.shipping_methods = own;
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    expect(await verifyShippingPriceFresh(TENANT, "m1", 5, { zip: "01310100", subtotal: 120 })).toEqual({ valid: true, type: "own_delivery" });
    expect(await verifyShippingPriceFresh(TENANT, "m1", 8.5, { zip: "01310100", subtotal: 120 })).toEqual({ valid: false });
  });

  it("outras modalidades não consultam zona", async () => {
    tables.shipping_methods = { data: { price: 19.9, type: "flat_rate" } };
    expect(await verifyShippingPriceFresh(TENANT, "m2", 19.9, { zip: "99999999", subtotal: 1 })).toEqual({ valid: true, type: "flat_rate" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("provedor flat_rate com entrega própria por região", () => {
  const methods = [
    { id: "own", name: "Motoboy", price: 5, estimated_days: 3, type: "own_delivery" },
    { id: "pick", name: "Retirar", price: 0, estimated_days: null, type: "pickup" },
  ];
  beforeEach(() => {
    tables.shipping_settings = { data: { enabled: true } };
    tables.shipping_methods = { data: methods };
  });
  const quote = (subtotal = 120) => createFlatRateProvider().getQuote(TENANT, "01310100", null, { subtotal });

  it("dentro da área: preço, prazo e zona da zona (não os da modalidade)", async () => {
    rpc.mockResolvedValueOnce(ok());
    const result = await quote();
    expect(result).toEqual({
      status: "ok",
      options: [
        { id: "own", name: "Motoboy", price: 8.5, estimatedDays: 1, type: "own_delivery", zoneName: "Centro", free: false, missingForFree: 80 },
        { id: "pick", name: "Retirar", price: 0, estimatedDays: null, type: "pickup" },
      ],
    });
  });

  it("fora da área: a entrega própria some e vem o aviso; a retirada continua", async () => {
    rpc.mockResolvedValueOnce({ data: { status: "out_of_area" }, error: null });
    expect(await quote()).toEqual({ status: "ok", options: [{ id: "pick", name: "Retirar", price: 0, estimatedDays: null, type: "pickup" }], ownDelivery: { kind: "out_of_area" } });
  });

  it("abaixo do mínimo: some e avisa o mínimo", async () => {
    rpc.mockResolvedValueOnce(ok({ belowMinimum: true, minOrder: "200.00" }));
    expect(await quote(10)).toMatchObject({ status: "ok", ownDelivery: { kind: "below_minimum", minOrder: 200 } });
  });

  it("só entrega própria e fora da área: indisponível, com o aviso", async () => {
    tables.shipping_methods = { data: [methods[0]] };
    rpc.mockResolvedValueOnce({ data: { status: "out_of_area" }, error: null });
    expect(await quote()).toEqual({ status: "unavailable", ownDelivery: { kind: "out_of_area" } });
  });

  it("chave do plano desligada: some sem aviso", async () => {
    rpc.mockResolvedValue({ data: { status: "disabled" }, error: null });
    const result = await quote();
    expect(result).toMatchObject({ status: "ok", options: [expect.objectContaining({ id: "pick" })] });
    expect(result).not.toHaveProperty("ownDelivery");
  });

  it("sem o rascunho: a opção antiga, com o preço fixo da modalidade", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "x" } });
    expect(await quote()).toEqual({
      status: "ok",
      options: [
        { id: "own", name: "Motoboy", price: 5, estimatedDays: 3, type: "own_delivery" },
        { id: "pick", name: "Retirar", price: 0, estimatedDays: null, type: "pickup" },
      ],
    });
  });
});
