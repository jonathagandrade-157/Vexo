/**
 * J-3 — cores sugeridas a partir do logo. 100% no navegador, sobre pixels que o próprio navegador já decodificou
 * (um `<img>` desenhado num canvas pequeno): nada de imagem vai para o servidor para isto, e nenhum arquivo é
 * interpretado à mão. Este módulo é puro (recebe os pixels RGBA) para poder ser testado com imagens sintéticas.
 *
 * Regras: ignora o que é transparente, o que é quase branco, quase preto e os cinzas (pouca saturação) — o fundo e a
 * "tinta" do logo não são a cor da marca. Agrupa o resto por cor parecida, ordena pelo que mais aparece e devolve até
 * 3 cores bem diferentes entre si. Se não sobra nenhuma cor marcante (logo preto e branco, cinza), diz isso em vez de
 * inventar: quem chama mostra "escolha uma".
 */

export const MAX_LOGO_SUGGESTIONS = 3;
const MIN_SATURATION = 0.2;
const MIN_LIGHTNESS = 0.1;
const MAX_LIGHTNESS = 0.92;
const MIN_ALPHA = 128;
/** Uma cor só vale se cobre pelo menos esta fração dos pixels com cor (evita sugerir um detalhe de 2 pixels). */
const MIN_SHARE = 0.04;
const BUCKET_STEP = 32;
const MIN_DISTANCE = 70;

export interface LogoColorResult {
  colors: string[];
  /** "ok": há sugestões; "no-strong-color": logo sem cor marcante (preto/branco/cinza ou vazio). */
  status: "ok" | "no-strong-color";
}

function toHex(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
}

function saturationAndLightness(r: number, g: number, b: number): { s: number; l: number } {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const l = (max + min) / 2;
  if (max === min) return { s: 0, l };
  const d = max - min;
  return { s: l > 0.5 ? d / (2 - max - min) : d / (max + min), l };
}

function distance(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** `pixels`: RGBA, 4 bytes por pixel (o `data` de um `ImageData`). */
export function suggestLogoColors(pixels: ArrayLike<number>, max: number = MAX_LOGO_SUGGESTIONS): LogoColorResult {
  const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
  let colored = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const r = pixels[i]!;
    const g = pixels[i + 1]!;
    const b = pixels[i + 2]!;
    if (pixels[i + 3]! < MIN_ALPHA) continue;
    const { s, l } = saturationAndLightness(r, g, b);
    if (s < MIN_SATURATION || l < MIN_LIGHTNESS || l > MAX_LIGHTNESS) continue;
    colored += 1;
    const key = `${Math.floor(r / BUCKET_STEP)},${Math.floor(g / BUCKET_STEP)},${Math.floor(b / BUCKET_STEP)}`;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.count += 1;
      bucket.r += r;
      bucket.g += g;
      bucket.b += b;
    } else buckets.set(key, { count: 1, r, g, b });
  }
  if (colored === 0) return { colors: [], status: "no-strong-color" };

  const candidates = [...buckets.values()]
    .filter((bucket) => bucket.count / colored >= MIN_SHARE)
    .sort((a, b) => b.count - a.count || a.r - b.r || a.g - b.g || a.b - b.b)
    .map((bucket) => [bucket.r / bucket.count, bucket.g / bucket.count, bucket.b / bucket.count] as const);

  const picked: (readonly [number, number, number])[] = [];
  for (const candidate of candidates) {
    if (picked.length >= max) break;
    if (picked.every((p) => distance(p, candidate) >= MIN_DISTANCE)) picked.push(candidate);
  }
  const colors = picked.map(([r, g, b]) => `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase());
  return { colors, status: colors.length > 0 ? "ok" : "no-strong-color" };
}

const SAMPLE_SIZE = 64;

/** `image` já carregada (evento `load` disparado). Qualquer falha devolve "sem cor marcante": nunca bloqueia o lojista. */
export function suggestLogoColorsFromImage(image: HTMLImageElement): LogoColorResult {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { colors: [], status: "no-strong-color" };
    // Mantém a proporção: esticar o logo para um quadrado distorceria só o peso das cores, mas o desenho fica fiel.
    const scale = Math.min(SAMPLE_SIZE / image.naturalWidth, SAMPLE_SIZE / image.naturalHeight);
    const w = Math.max(1, Math.round(image.naturalWidth * scale));
    const h = Math.max(1, Math.round(image.naturalHeight * scale));
    ctx.drawImage(image, Math.floor((SAMPLE_SIZE - w) / 2), Math.floor((SAMPLE_SIZE - h) / 2), w, h);
    return suggestLogoColors(ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data);
  } catch {
    return { colors: [], status: "no-strong-color" };
  }
}
