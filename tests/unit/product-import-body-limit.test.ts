import { describe, expect, it } from "vitest";

import { checkImportBodyHeaders, IMPORT_BODY_OVERHEAD } from "@/features/product-import/body-limit";
import { IMPORT_MAX_BYTES } from "@/features/product-import/csv";

const h = (init: Record<string, string>) => new Headers(init);

describe("limite do corpo da importação", () => {
  it("o teto cabe no corpo padrão de 4,5 MB da Vercel, com a folga do multipart", () => {
    expect(IMPORT_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(IMPORT_MAX_BYTES + IMPORT_BODY_OVERHEAD).toBeLessThan(4.5 * 1024 * 1024);
  });
  it("sem Content-Length (ou inválido) a resposta é 411: nunca vira 'zero bytes'", () => {
    const bad: Record<string, string>[] = [{}, { "content-length": "" }, { "content-length": "abc" }, { "content-length": "-5" }, { "content-length": "1e9" }, { "content-length": "12 13" }];
    for (const init of bad) {
      expect(checkImportBodyHeaders(h(init))?.status, JSON.stringify(init)).toBe(411);
    }
  });
  it("corpo em pedaços (Transfer-Encoding) é 411 mesmo com Content-Length", () => {
    expect(checkImportBodyHeaders(h({ "transfer-encoding": "chunked" }))?.status).toBe(411);
    expect(checkImportBodyHeaders(h({ "transfer-encoding": "chunked", "content-length": "100" }))?.status).toBe(411);
  });
  it("acima do teto é 413 com o limite no texto; no teto e abaixo passa", () => {
    const over = checkImportBodyHeaders(h({ "content-length": String(IMPORT_MAX_BYTES + IMPORT_BODY_OVERHEAD + 1) }));
    expect(over).toMatchObject({ status: 413, message: expect.stringContaining("4 MB") });
    expect(checkImportBodyHeaders(h({ "content-length": String(IMPORT_MAX_BYTES + IMPORT_BODY_OVERHEAD) }))).toBeNull();
    expect(checkImportBodyHeaders(h({ "content-length": "1200" }))).toBeNull();
  });
});
