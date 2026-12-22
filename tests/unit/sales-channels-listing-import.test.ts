import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServiceRoleClient: vi.fn() }));
vi.mock("@/lib/sales-channels/repository", () => ({ getConnectionById: vi.fn() }));
vi.mock("@/lib/sales-channels/shopee/service", () => ({ shopeeAuthProvider: vi.fn() }));
vi.mock("@/lib/sales-channels/tiktokshop/service", () => ({ tiktokShopAuthProvider: vi.fn() }));

import { htmlToText, mapShopeeListingDraft, mapTikTokShopListingDraft } from "@/lib/sales-channels/listing-draft";
import { isAllowedImageUrl, isListingAutoImportEnabled, runListingAutoImport, type AutoImportDeps } from "@/lib/sales-channels/listing-import";
import type { ConnectionRow } from "@/lib/sales-channels/repository";

describe("rascunho do anúncio — Shopee", () => {
  it("anúncio com variações: opções pelo tier, preço de tabela (sem promoção), imagens", () => {
    const draft = mapShopeeListingDraft(
      {
        item_id: 500,
        item_name: " Camiseta Básica ",
        description: "Algodão.",
        has_model: true,
        image: { image_url_list: ["https://down-br.img.susercontent.com/file/a", "https://down-br.img.susercontent.com/file/a", "http://x/b"] },
      },
      {
        tier_variation: [{ name: "Tamanho", option_list: [{ option: "M" }, { option: "G" }] }],
        model: [
          { model_id: 11, model_sku: "CAM-M", tier_index: [0], price_info: [{ original_price: 99.9, current_price: 79.9 }] },
          { model_id: 12, model_sku: "", tier_index: [1], price_info: [{ original_price: 109.9 }] },
        ],
      },
    );
    expect(draft).toEqual({
      title: "Camiseta Básica",
      description: "Algodão.",
      images: ["https://down-br.img.susercontent.com/file/a"],
      variations: [
        { external_variation_id: "11", sku: "CAM-M", price: 99.9, options: [{ name: "Tamanho", value: "M" }] },
        { external_variation_id: "12", sku: null, price: 109.9, options: [{ name: "Tamanho", value: "G" }] },
      ],
    });
  });

  it("anúncio sem variação: variação vazia com o preço do item; descrição estendida", () => {
    const draft = mapShopeeListingDraft(
      {
        item_id: "77",
        item_name: "Boné",
        item_sku: "BONE",
        description_type: "extended",
        description_info: { extended_description: { field_list: [{ field_type: "text", text: "Aba curva." }, { field_type: "image" }] } },
        has_model: false,
        price_info: [{ currency: "BRL", original_price: 39.9 }],
      },
      null,
    );
    expect(draft.description).toBe("Aba curva.");
    expect(draft.variations).toEqual([{ external_variation_id: "", sku: "BONE", price: 39.9, options: [] }]);
  });
});

describe("rascunho do anúncio — TikTok Shop", () => {
  it("SKUs viram variações com atributos; HTML vira texto; preço sale_price", () => {
    const draft = mapTikTokShopListingDraft({
      id: "1729000000000000001",
      title: "Camiseta",
      description: "<p>Algodão <b>100%</b></p><ul><li>Leve</li></ul><script>x()</script>",
      main_images: [{ urls: ["https://p16-oec-va.ibyteimg.com/a.jpeg"] }],
      skus: [
        { id: "1", seller_sku: "T-M", price: { sale_price: "120.00", currency: "BRL" }, sales_attributes: [{ name: "Tamanho", value_name: "M" }] },
        { id: "2", seller_sku: "T-G", price: { tax_exclusive_price: "130" }, sales_attributes: [{ name: "Tamanho", value_name: "G" }] },
      ],
    });
    expect(draft.description).toBe("Algodão 100%\n• Leve");
    expect(draft.images).toEqual(["https://p16-oec-va.ibyteimg.com/a.jpeg"]);
    expect(draft.variations).toEqual([
      { external_variation_id: "1", sku: "T-M", price: 120, options: [{ name: "Tamanho", value: "M" }] },
      { external_variation_id: "2", sku: "T-G", price: 130, options: [{ name: "Tamanho", value: "G" }] },
    ]);
  });

  it("produto de um SKU só fica sem opções (produto simples)", () => {
    const draft = mapTikTokShopListingDraft({
      id: "9",
      title: "Caneca",
      skus: [{ id: "91", seller_sku: null, price: { sale_price: "0" }, sales_attributes: [{ name: "Cor", value_name: "Branca" }] }],
    });
    expect(draft.variations).toEqual([{ external_variation_id: "91", sku: null, price: null, options: [] }]);
  });

  it("htmlToText tolera vazio", () => {
    expect(htmlToText(null)).toBeNull();
    expect(htmlToText("<p> </p>")).toBeNull();
  });
});

describe("imagens: só CDNs oficiais dos canais, por HTTPS", () => {
  it.each([
    ["https://down-br.img.susercontent.com/file/x", true],
    ["https://p16-oec-va.ibyteimg.com/a.jpeg", true],
    ["https://p19-oec.tiktokcdn.com/a.jpeg", true],
    ["http://down-br.img.susercontent.com/file/x", false],
    ["https://susercontent.com.evil.test/x", false],
    ["https://evilsusercontent.com/x", false],
    ["https://user:pw@down-br.img.susercontent.com/x", false],
    ["https://down-br.img.susercontent.com:8443/x", false],
    ["https://169.254.169.254/latest", false],
    ["nada", false],
  ])("%s → %s", (url, ok) => {
    expect(isAllowedImageUrl(url)).toBe(ok);
  });
});

describe("adesão aos anúncios novos (cron)", () => {
  const connection: ConnectionRow = { id: "c1", tenant_id: "t1", channel: "shopee", status: "connected", external_account_id: "1" };
  const draft = { title: "Boné", description: null, images: ["https://down-br.img.susercontent.com/file/a"], variations: [] };

  function deps(overrides: Partial<AutoImportDeps> = {}): AutoImportDeps {
    return {
      candidates: vi.fn(async () => [
        { connection_id: "c1", channel: "shopee", external_item_id: "1" },
        { connection_id: "c1", channel: "shopee", external_item_id: "2" },
        { connection_id: "c1", channel: "mercadolivre", external_item_id: "3" },
        { connection_id: "c1", channel: "shopee", external_item_id: "4" },
      ]),
      connection: vi.fn(async () => connection),
      draft: vi.fn(async (_c, item: string) => (item === "4" ? null : draft)),
      importListing: vi.fn(async (_c, item: string) => (item === "1" ? { action: "create", product_id: "p1" } : { action: "review" })),
      images: vi.fn(async () => undefined),
      ...overrides,
    };
  }

  it("é desligada por padrão", () => {
    expect(isListingAutoImportEnabled({})).toBe(false);
    expect(isListingAutoImportEnabled({ SALES_CHANNEL_LISTING_IMPORT: "enabled" })).toBe(true);
  });

  it("cria, manda para revisão, ignora canal sem importação e conta falhas; imagens só do produto criado", async () => {
    const d = deps();
    const result = await runListingAutoImport(Date.now() + 60_000, d);
    expect(result).toEqual({ checked: 3, created: 1, linked: 0, review: 1, failed: 1 });
    expect(d.connection).toHaveBeenCalledTimes(1);
    expect(d.images).toHaveBeenCalledWith("t1", "p1", draft.images);
  });

  it("erro do canal num anúncio não para os outros", async () => {
    const d = deps({
      draft: vi.fn(async (_c, item: string) => {
        if (item === "1") throw new Error("boom");
        return draft;
      }),
    });
    const result = await runListingAutoImport(Date.now() + 60_000, d);
    expect(result.failed).toBe(1);
    expect(result.review).toBe(2);
  });

  it("conexão que caiu não importa nada", async () => {
    const d = deps({ connection: vi.fn(async () => ({ ...connection, status: "needs_reconnection" as const })) });
    const result = await runListingAutoImport(Date.now() + 60_000, d);
    expect(d.importListing).not.toHaveBeenCalled();
    expect(result.created).toBe(0);
  });
});
