import { describe, expect, it } from "vitest";

import { describeAfterSalesError, describeDifference, differenceCents } from "@/features/after-sales/after-sales-schema";
import { formatCents } from "@/features/pos/schema";

describe("pós-venda: diferença e mensagens", () => {
  it("troca M (R$ 100) por G (R$ 120): cliente paga R$ 20", () => {
    const diff = differenceCents([{ unitPriceCents: 10000, quantity: 1 }], [{ unitPriceCents: 12000, quantity: 1 }]);
    expect(diff).toBe(2000);
    expect(describeDifference(diff, formatCents)).toMatch(/^Cliente paga R\$\s?20,00$/);
  });

  it("devolução parcial: loja devolve; troca sem diferença", () => {
    const diff = differenceCents(
      [
        { unitPriceCents: 5000, quantity: 1 },
        { unitPriceCents: 10000, quantity: 1 },
      ],
      [],
    );
    expect(diff).toBe(-15000);
    expect(describeDifference(diff, formatCents)).toMatch(/^Loja devolve R\$\s?150,00/);
    expect(describeDifference(differenceCents([{ unitPriceCents: 100, quantity: 2 }], [{ unitPriceCents: 200, quantity: 1 }]), formatCents)).toBe("Sem diferença de valor");
  });

  it("traduz os erros do banco", () => {
    expect(describeAfterSalesError("insufficient permission to refund")).toMatch(/gerente/);
    expect(describeAfterSalesError("insufficient permission for after-sales")).toBe("Você não tem permissão para esta ação.");
    expect(describeAfterSalesError("case already settled")).toMatch(/já foi acertado/);
    expect(describeAfterSalesError("not enough cash in the drawer")).toMatch(/gaveta/);
    expect(describeAfterSalesError("quantity above what can still be returned")).toMatch(/ainda pode voltar/);
    expect(describeAfterSalesError(undefined)).toBe("Não foi possível concluir. Tente de novo.");
  });
});
