import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  getPublicEnv: () => ({ NEXT_PUBLIC_SITE_URL: "https://vexo.test" }),
}));

import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import manifest from "@/app/manifest";

describe("rotas de descoberta pública", () => {
  it("expõe as páginas públicas no sitemap sem indexar áreas privadas", () => {
    expect(sitemap()).toEqual([
      {
        url: "https://vexo.test",
        changeFrequency: "weekly",
        priority: 1,
      },
      {
        url: "https://vexo.test/termos",
        changeFrequency: "monthly",
        priority: 0.3,
      },
      {
        url: "https://vexo.test/privacidade",
        changeFrequency: "monthly",
        priority: 0.3,
      },
    ]);

    const metadata = robots();
    expect(metadata.sitemap).toBe("https://vexo.test/sitemap.xml");
    expect(metadata.rules).toEqual(
      expect.objectContaining({
        allow: ["/", "/loja/"],
        disallow: expect.arrayContaining(["/api/", "/master/", "/painel/", "/loja/*/checkout"]),
      }),
    );
  });

  it("expõe metadados instaláveis coerentes com a identidade da Only Seller", () => {
    expect(manifest()).toEqual(
      expect.objectContaining({
        name: "Only Seller — Loja online",
        short_name: "Only Seller",
        start_url: "/",
        display: "standalone",
        lang: "pt-BR",
      }),
    );
    // JON-268: marca nova. Ícone vetorial, mais os PNG 192 e 512 que a instalação exige.
    expect(manifest().icons).toEqual([
      expect.objectContaining({ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }),
      expect.objectContaining({ src: "/marca/onlyseller-icone-192.png", sizes: "192x192", type: "image/png" }),
      expect.objectContaining({ src: "/marca/onlyseller-icone-512.png", sizes: "512x512", type: "image/png" }),
    ]);
    expect(manifest().theme_color).toBe("#0B090A");
    expect(manifest().background_color).toBe("#0B090A");
  });
});
