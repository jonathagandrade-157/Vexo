import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * JON-266 F-marca — a marca do painel do lojista, da vitrine e do checkout é a DA LOJA. A Only Seller só aparece na
 * página inicial, no cadastro e login, no painel master, em Assinatura, em Suporte e nos documentos legais (mais o
 * selo "Criado com Only Seller" no rodapé da vitrine, que é texto).
 *
 * 1. `<Logo>` (e o `BrandMark`, que o envolve) não pode ser importado em `components/painel`, `app/painel`,
 *    `components/storefront` nem `app/loja`.
 * 2. O nome "Only Seller" não pode aparecer em texto nessas quatro pastas, fora de uma lista explícita de exceções.
 */

const ROOT = process.cwd();
const SCOPE = ["components/painel", "app/painel", "components/storefront", "app/loja"];

/** Exceções de TEXTO, por arquivo ou pasta (a relação comercial com a Only Seller e o selo da vitrine). */
const TEXT_EXCEPTIONS = [
  "components/storefront/storefront-footer.tsx", // selo discreto "Criado com Only Seller", em todos os planos
  "app/painel/assinatura/", // "Sua assinatura Only Seller"
  "app/painel/suporte/",
  "components/painel/billing/",
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(rel);
  }
  return out;
}

/** Tira comentários de bloco e de linha; o que resta é código e texto que chega à tela. */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

const LOGO_IMPORT = /from\s+["'](?:@\/components\/brand\/logo(?:-geometry)?|@\/components\/ui\/brand-mark|\.{1,2}\/(?:[\w-]+\/)*brand-mark)["']/;
const BRAND_TEXT = /Only ?Seller/;

export function brandViolations(files: Record<string, string>): string[] {
  const found: string[] = [];
  for (const [file, raw] of Object.entries(files)) {
    const code = stripComments(raw);
    if (LOGO_IMPORT.test(code)) found.push(`${file}: importa o Logo/BrandMark da Only Seller`);
    if (BRAND_TEXT.test(code) && !TEXT_EXCEPTIONS.some((ex) => file === ex || (ex.endsWith("/") && file.startsWith(ex)))) {
      found.push(`${file}: cita "Only Seller" no texto`);
    }
  }
  return found;
}

describe("marca da loja no painel e na vitrine (F-marca)", () => {
  const files = Object.fromEntries(SCOPE.flatMap((dir) => walk(dir)).map((file) => [file, readFileSync(join(ROOT, file), "utf8")]));

  it("há arquivos nas quatro pastas (a guarda não passa por estar vazia)", () => {
    expect(Object.keys(files).length).toBeGreaterThan(200);
  });

  it("nenhum import do Logo e nenhuma citação de Only Seller fora das exceções", () => {
    expect(brandViolations(files)).toEqual([]);
  });

  it("o selo da vitrine continua no rodapé, como texto", () => {
    expect(files["components/storefront/storefront-footer.tsx"]).toContain("Criado com Only Seller");
  });

  it("mutação: a guarda pega import do Logo, título com a marca e texto novo", () => {
    expect(brandViolations({ "components/painel/x.tsx": 'import { Logo } from "@/components/brand/logo";' })).toHaveLength(1);
    expect(brandViolations({ "components/painel/x.tsx": 'import { BrandMark } from "@/components/ui/brand-mark";' })).toHaveLength(1);
    expect(brandViolations({ "app/painel/pedidos/page.tsx": 'export const metadata = { title: "Pedidos — Only Seller" };' })).toHaveLength(1);
    expect(brandViolations({ "components/storefront/x.tsx": "<p>Pagamento confirmado pela Only Seller</p>" })).toHaveLength(1);
    expect(brandViolations({ "app/loja/[slug]/page.tsx": "const t = `${name} — OnlySeller`;" })).toHaveLength(1);
  });

  it("mutação: comentário e exceções declaradas não contam", () => {
    expect(brandViolations({ "components/painel/x.tsx": "// a Only Seller não aparece aqui\n/* Only Seller */ const a = 1;" })).toEqual([]);
    expect(brandViolations({ "components/storefront/storefront-footer.tsx": "<span>Criado com Only Seller</span>" })).toEqual([]);
    expect(brandViolations({ "app/painel/assinatura/page.tsx": "<h1>Sua assinatura Only Seller</h1>" })).toEqual([]);
  });
});
