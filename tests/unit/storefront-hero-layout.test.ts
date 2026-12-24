import { describe, expect, it } from "vitest";

import { storefrontHeroBoxClass } from "@/components/storefront/templates/hero-layout";

describe("storefrontHeroBoxClass", () => {
  it("com banner mantém a altura mínima do modelo e o respiro largo", () => {
    expect(storefrontHeroBoxClass(true, "min-h-[460px]")).toBe("min-h-[460px] py-24");
  });

  it("sem banner não reserva altura: só o respiro do conteúdo", () => {
    const cls = storefrontHeroBoxClass(false, "min-h-[460px]");
    expect(cls).toBe("py-10 md:py-14");
    expect(cls).not.toContain("min-h");
  });
});
