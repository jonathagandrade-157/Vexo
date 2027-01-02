import { describe, expect, it } from "vitest";

import { checkoutSchema, friendlyCheckoutError } from "@/features/checkout/schema";
import { withScheduleChoice } from "@/features/shipping/schedule-address";

const address = { zip: "01310100", street: "Rua A", number: "1", complement: null, neighborhood: "Centro", city: "São Paulo", state: "SP" };
const choice = { scheduledDate: "2027-03-01", scheduledSlot: "manha" };

describe("withScheduleChoice", () => {
  it("entrega própria com dia e faixa: as duas chaves entram no endereço congelado, sem mexer no resto", () => {
    expect(withScheduleChoice(address, "own_delivery", choice)).toEqual({ ...address, ...choice });
  });
  it("retirada, frete fixo, Melhor Envio e modalidade desconhecida nunca levam agendamento (mesmo que o navegador envie)", () => {
    for (const type of ["pickup", "flat_rate", "melhor_envio", null]) expect(withScheduleChoice(address, type, choice)).toEqual(address);
  });
  it("sem uma das duas chaves não inventa nada; o banco recusa com 'delivery schedule required'", () => {
    expect(withScheduleChoice(address, "own_delivery", { scheduledDate: "2027-03-01" })).toEqual(address);
    expect(withScheduleChoice(address, "own_delivery", { scheduledSlot: "manha" })).toEqual(address);
  });
  it("sem endereço (retirada) continua sem endereço", () => {
    expect(withScheduleChoice(null, "own_delivery", choice)).toBeNull();
  });
  it("não altera o objeto recebido", () => {
    const copy = { ...address };
    withScheduleChoice(copy, "own_delivery", choice);
    expect(copy).toEqual(address);
  });
});

describe("mensagens de recusa do agendamento", () => {
  const cases: [string, RegExp][] = [
    ["delivery schedule required", /dia e o horário/],
    ["delivery schedule slot full", /lotou/],
    ["delivery schedule slot past", /já passou/],
    ["delivery schedule slot too soon", /perto demais/],
    ["delivery schedule day not served", /dia da semana/],
    ["delivery schedule out of window", /fora do período/],
    ["delivery schedule slot unknown", /não está mais disponível/],
    ["delivery schedule bad date", /dia válido/],
    ["delivery schedule not enabled", /não agenda/],
  ];
  it.each(cases)("%s vira texto claro em português", (raw, expected) => {
    expect(friendlyCheckoutError(raw)).toMatch(expected);
  });
});

describe("campos do agendamento no formulário", () => {
  const base = { customerName: "Ana Souza", customerEmail: "ana@example.com", customerPhone: "11999999999" };
  it("aceita data e faixa bem formadas e descarta vazio", () => {
    const ok = checkoutSchema.safeParse({ ...base, scheduledDate: "2027-03-01", scheduledSlot: "manha" });
    expect(ok.success && ok.data.scheduledSlot).toBe("manha");
    const empty = checkoutSchema.safeParse({ ...base, scheduledDate: "", scheduledSlot: "" });
    expect(empty.success && empty.data.scheduledDate).toBeUndefined();
  });
  it("recusa formato fora do esperado (nada de texto livre indo para o banco)", () => {
    expect(checkoutSchema.safeParse({ ...base, scheduledDate: "01/03/2027" }).success).toBe(false);
    expect(checkoutSchema.safeParse({ ...base, scheduledSlot: "'; drop table" }).success).toBe(false);
  });
});
