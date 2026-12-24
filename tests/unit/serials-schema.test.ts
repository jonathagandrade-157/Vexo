import { describe, expect, it } from "vitest";

import { describeSerialError, normalizeSerial, parseSerialList, parseWarrantyMonths, warrantyLabel } from "@/features/serials/serials-schema";

describe("números de série (JON-196)", () => {
  it("normaliza como o banco: sem espaços e em maiúsculas", () => {
    expect(normalizeSerial("  sn 12-ab ")).toBe("SN12-AB");
  });

  it("lista aceita linhas, vírgulas e ponto e vírgula; acusa repetidas e inválidas", () => {
    expect(parseSerialList("SN1\nSN2, SN3;SN4\n\n")).toEqual({ serials: ["SN1", "SN2", "SN3", "SN4"] });
    expect(parseSerialList("  \n ").error).toBe("Informe ao menos um número de série.");
    expect(parseSerialList("SN1\nsn 1").error).toBe("Número de série repetido na lista: sn 1");
    expect(parseSerialList("SN1\nab").error).toBe("Número de série inválido: ab");
    expect(parseSerialList(Array.from({ length: 501 }, (_, i) => `SN${i}`).join("\n")).error).toBe("Registre no máximo 500 séries por vez.");
  });

  it("garantia em meses de 0 a 120", () => {
    expect(parseWarrantyMonths("12")).toBe(12);
    expect(parseWarrantyMonths("")).toBe(0);
    expect(parseWarrantyMonths(121)).toBeNull();
    expect(parseWarrantyMonths("-1")).toBeNull();
    expect(parseWarrantyMonths("1.5")).toBe(1); // parseInt: o campo numérico não envia fração
  });

  it("rótulo da garantia conforme a data", () => {
    const today = new Date("2026-12-22T12:00:00Z");
    expect(warrantyLabel(null, today)).toBe("Sem garantia");
    expect(warrantyLabel("2027-12-22", today)).toBe("Garantia até 22/12/2027");
    expect(warrantyLabel("2026-12-22", today)).toBe("Garantia até 22/12/2026");
    expect(warrantyLabel("2026-12-21", today)).toBe("Garantia vencida em 21/12/2026");
  });

  it("a garantia vale até o fim do dia em Brasília, não até 21h (data UTC já é amanhã)", () => {
    const evening = new Date("2026-12-23T01:30:00Z"); // 22h30 de 22/12 em Brasília
    expect(warrantyLabel("2026-12-22", evening)).toBe("Garantia até 22/12/2026");
    expect(warrantyLabel("2026-12-21", evening)).toBe("Garantia vencida em 21/12/2026");
    const afterMidnight = new Date("2026-12-23T03:05:00Z"); // 00h05 de 23/12 em Brasília
    expect(warrantyLabel("2026-12-22", afterMidnight)).toBe("Garantia vencida em 22/12/2026");
  });

  it("traduz os erros do banco sem expor o texto técnico", () => {
    expect(describeSerialError("serial number already registered: SN220-1")).toBe("O número de série SN220-1 já está cadastrado.");
    expect(describeSerialError("more serial numbers than units in stock")).toContain("mais números de série do que unidades");
    expect(describeSerialError("serial number not available: SN1")).toBe("O número de série SN1 já foi vendido ou não está em estoque.");
    expect(describeSerialError("serial number not found: SN9")).toBe("Número de série SN9 não cadastrado para este produto.");
    expect(describeSerialError("serial number not found")).toBe("Número de série não encontrado.");
    expect(describeSerialError("replacement serial number not available")).toBe("A unidade substituta precisa estar em estoque e ser da mesma variação.");
    expect(describeSerialError("out of warranty")).toContain("Fora da garantia");
    expect(describeSerialError("explain why the warranty was rejected")).toBe("Explique o motivo da recusa.");
    expect(describeSerialError("product already has serial numbers")).toContain("não pode ser desligado");
    expect(describeSerialError("insufficient permission for serial numbers")).toBe("Sua função não permite esta ação.");
    expect(describeSerialError('duplicate key value violates unique constraint "product_serials_tenant_id_product_id_serial_norm_key"')).toBe("Um dos números de série já está cadastrado.");
    expect(describeSerialError('duplicate key value violates unique constraint "x"')).toBe("Não foi possível concluir. Tente de novo.");
  });
});
