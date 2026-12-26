/**
 * Número digitado por gente no Brasil: vírgula decimal e ponto de milhar
 * ("12,5", "15,00", "1.500,00", "1.500"). Também aceita o ponto decimal
 * colado de outro lugar ("12.5") quando não pode ser milhar.
 *
 * Regras:
 * - "R$" e espaços são ignorados;
 * - com vírgula: a vírgula é o decimal e os pontos só podem separar milhar
 *   em grupos de 3 ("1.500,00" = 1500; "1.50,00" é inválido);
 * - sem vírgula: pontos em grupos de 3 são milhar ("1.500" = 1500, nunca
 *   1,50); um ponto seguido de 1 ou 2 dígitos é decimal ("12.5" = 12,5);
 * - mais casas que `maxDecimals` é recusado, sem arredondar em silêncio.
 *
 * Mesmo espírito de `parseMoneyToCents` do PDV (features/pos/schema.ts),
 * que trata só valor em reais e recusa "1.500"; este serve também para
 * percentual e quantidade inteira.
 */

export type BrNumberResult = { ok: true; value: number } | { ok: false; reason: "format" | "decimals" };

const THOUSANDS_INT = /^\d{1,3}(\.\d{3})+$/;
const BR_WITH_COMMA = /^(\d{1,3}(\.\d{3})+|\d+),(\d+)$/;
const PLAIN = /^\d+(\.(\d+))?$/;

export function parseBrNumber(input: string, maxDecimals = 2): BrNumberResult {
  const raw = input.replace(/R\$/gi, "").replace(/[\s\u00a0]/g, "");
  if (raw === "") return { ok: false, reason: "format" };

  let whole: string;
  let fraction = "";
  const comma = BR_WITH_COMMA.exec(raw);
  if (comma) {
    whole = comma[1]!.replace(/\./g, "");
    fraction = comma[3]!;
  } else if (THOUSANDS_INT.test(raw)) {
    whole = raw.replace(/\./g, "");
  } else if (PLAIN.test(raw)) {
    [whole, fraction = ""] = raw.split(".") as [string, string?];
  } else {
    return { ok: false, reason: "format" };
  }

  if (fraction.length > maxDecimals) return { ok: false, reason: "decimals" };
  const value = Number(fraction ? `${whole}.${fraction}` : whole);
  if (!Number.isFinite(value) || !Number.isSafeInteger(Math.trunc(value))) return { ok: false, reason: "format" };
  return { ok: true, value };
}
