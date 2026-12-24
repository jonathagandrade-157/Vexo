import { describe, expect, it } from "vitest";

import { STOREFRONT_TEMPLATES } from "@/features/settings/appearance-schema";
import { PRODUCT_PAGE_LAYOUTS, productPageLayout } from "@/features/storefront/product-page-layout";

describe("disposição da página do produto por modelo", () => {
  it("os 5 modelos têm disposição e cada um escolhe a galeria pedida", () => {
    expect(Object.keys(PRODUCT_PAGE_LAYOUTS).sort()).toEqual([...STOREFRONT_TEMPLATES].sort());
    expect(PRODUCT_PAGE_LAYOUTS.commerce.gallery).toBe("thumbs");
    expect(PRODUCT_PAGE_LAYOUTS.premium.gallery).toBe("thumbs");
    expect(PRODUCT_PAGE_LAYOUTS.premium.centered).toBe(true);
    expect(PRODUCT_PAGE_LAYOUTS.minimal.gallery).toBe("carousel");
    expect(PRODUCT_PAGE_LAYOUTS.editorial.gallery).toBe("wide");
    expect(PRODUCT_PAGE_LAYOUTS.editorial.descriptionCell).toBeTruthy();
    expect(PRODUCT_PAGE_LAYOUTS.fashion.gallery).toBe("pair");
  });

  it("a coluna de compra acompanha a rolagem em todos", () => {
    for (const layout of Object.values(PRODUCT_PAGE_LAYOUTS)) expect(layout.column).toContain("md:sticky");
  });

  it("modelo desconhecido ou ausente usa o commerce", () => {
    expect(productPageLayout(undefined)).toBe(PRODUCT_PAGE_LAYOUTS.commerce);
    expect(productPageLayout("outro")).toBe(PRODUCT_PAGE_LAYOUTS.commerce);
    expect(productPageLayout("fashion")).toBe(PRODUCT_PAGE_LAYOUTS.fashion);
  });
});
