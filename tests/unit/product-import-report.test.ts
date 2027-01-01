import { describe, expect, it } from "vitest";

import { csvCell, errorReportCsv, templateCsv } from "@/features/product-import/report";
import { validateSheet } from "@/features/product-import/validate";
import { parseCsv } from "@/features/product-import/csv";

describe("arquivos que saem da importação", () => {
  it("toda célula que abre fórmula ganha apóstrofo (CSV injection); o resto fica como está", () => {
    for (const text of ["=1+1", "+cmd", "-2+3", "@SOMA(A1)", "\tx", '=HYPERLINK("http://x","y")']) expect(csvCell(text).replace(/^"/, "")).toMatch(/^'/);
    expect(csvCell("Bolsa azul")).toBe("Bolsa azul");
    expect(csvCell(12)).toBe("12");
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell('diz "oi"')).toBe('"diz ""oi"""');
    expect(csvCell("duas\nlinhas")).toBe("duas linhas");
  });

  it("o relatório traz só linhas com problema, com BOM e `;`, e nenhuma célula abre fórmula", () => {
    const csv = errorReportCsv([
      { line: 2, label: "ok", status: "ok", messages: [], warnings: [] },
      { line: 3, label: "=HYPERLINK(1)", status: "error", messages: ["Nome: começa com \"=\"."], warnings: [] },
      { line: 4, label: "Bolsa", status: "skip", messages: ["Já existe."], warnings: [] },
    ]);
    expect(csv.startsWith("\uFEFFLinha;Produto;Situação;O que ajustar\r\n")).toBe(true);
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(3);
    for (const cell of lines.slice(1).flatMap((l) => l.split(";"))) expect(cell).not.toMatch(/^[=+\-@]/);
    expect(lines[1]).toContain("'=HYPERLINK(1)");
  });

  it("o modelo para baixar é lido de volta sem erro, nos dois modos", () => {
    const ctx = { existing: [{ id: "p", name: "x", slug: "x", sku: "CAM-001", barcode: null, stockQuantity: 1, lowStockThreshold: null, hasVariants: false }], categories: [{ id: "8b1f0c52-2f0e-4c6e-9a51-3f1f3c7f0a11", name: "Roupas" }], productSlotsLeft: null, maxRows: 500 };
    const products = validateSheet(parseCsv(templateCsv("products")), { ...ctx, mode: "products" });
    expect(products.fatal).toBeNull();
    expect(products.rows.map((r) => r.status)).toEqual(["skip", "ok"]);
    const stock = validateSheet(parseCsv(templateCsv("stock")), { ...ctx, mode: "stock" });
    expect(stock.fatal).toBeNull();
    expect(stock.rows[0]!.status).toBe("ok");
  });
});
