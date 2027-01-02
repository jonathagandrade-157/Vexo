import { describe, expect, it } from "vitest";

import { describeFinanceError, parseAmountToCents, parseBankStatement, parseDate, parsePayoutReport } from "@/features/finance/finance-schema";

describe("financeiro: leitura de extratos", () => {
  it("valores e datas em formato brasileiro e internacional", () => {
    expect(parseAmountToCents("77,00")).toBe(7700);
    expect(parseAmountToCents("1.234,56")).toBe(123456);
    expect(parseAmountToCents("1234.56")).toBe(123456);
    expect(parseAmountToCents("-3,00")).toBe(-300);
    expect(parseAmountToCents("(3,00)")).toBe(-300);
    expect(parseAmountToCents("R$ 80")).toBe(8000);
    expect(parseAmountToCents("abc")).toBeNull();
    expect(parseAmountToCents("1,234")).toBe(1234_00);
    expect(parseDate("20/12/2026")).toBe("2026-12-20");
    expect(parseDate("2026-12-20")).toBe("2026-12-20");
    expect(parseDate("31/02/2026")).toBeNull();
  });

  it("repasse: R$ 80 bruto, R$ 3 de taxa, R$ 77 líquido", () => {
    const r = parsePayoutReport("data;pedido;lote;bruto;taxa;frete;ajuste;liquido\n20/12/2026;2000123;L-1;80,00;3,00;0,00;0,00;77,00\n");
    expect(r).toEqual({
      ok: true,
      lines: [{ line_no: 1, date: "2026-12-20", reference: "2000123", batch: "L-1", gross_cents: 8000, fee_cents: 300, shipping_cents: 0, adjustment_cents: 0, net_cents: 7700 }],
    });
    expect(parsePayoutReport("20/12/2026;2000123;L-1;80,00;3,00;0,00;0,00;0,00")).toEqual({ ok: false, error: "Linha 1: líquido precisa ser positivo." });
    expect(parsePayoutReport("20/12/2026;2000123;L-1")).toMatchObject({ ok: false });
  });

  it("extrato bancário com cabeçalho, vírgula como separador e valor com sinal", () => {
    const r = parseBankStatement("data,descricao,referencia,valor\n2026-12-21,Adquirente,FIN-000004,50.00\n2026-12-21,Aluguel,FIN-000001,-1500.00");
    expect(r).toEqual({
      ok: true,
      lines: [
        { line_no: 1, date: "2026-12-21", description: "Adquirente", reference: "FIN-000004", amount_cents: 5000 },
        { line_no: 2, date: "2026-12-21", description: "Aluguel", reference: "FIN-000001", amount_cents: -150000 },
      ],
    });
    expect(parseBankStatement("")).toEqual({ ok: false, error: "O arquivo não tem linhas." });
    expect(parseBankStatement("21/12/2026;X;FIN-1;0,00")).toEqual({ ok: false, error: "Linha 1: valor inválido." });
  });

  it("mensagens", () => {
    expect(describeFinanceError("amount above the open balance")).toBe("Valor acima do saldo em aberto.");
    expect(describeFinanceError("a reversal cannot be reversed")).toBe("Um estorno não pode ser estornado.");
    expect(describeFinanceError(undefined)).toBe("Não foi possível concluir. Tente de novo.");
  });
});
