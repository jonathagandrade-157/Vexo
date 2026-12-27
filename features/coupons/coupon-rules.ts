import { z } from "zod";

import { parseBrNumber } from "@/lib/number/br-number";

/**
 * JON-222 Vendas 1 — regras de apresentação do cupom. O valor do desconto,
 * os limites e as datas são decididos só no banco (`private.coupon_quote`,
 * migration 20261226100000_coupons.sql); aqui ficam a normalização do
 * código, o formulário do painel e as mensagens ao comprador.
 */

export const COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,29}$/;

/** Mesma normalização do banco (`private.coupon_normalize`): maiúsculas, sem espaços nas pontas. */
export function normalizeCouponCode(raw: string | null | undefined): string {
  return (raw ?? "").trim().toUpperCase();
}

export function isCouponCodeFormat(raw: string | null | undefined): boolean {
  return COUPON_CODE_PATTERN.test(normalizeCouponCode(raw));
}

/** Código digitado no formulário do checkout (campo `couponCode`), normalizado; vazio = sem cupom. */
export function couponCodeFromForm(formData: FormData): string | null {
  const raw = formData.get("couponCode");
  const code = normalizeCouponCode(typeof raw === "string" ? raw : null);
  return code === "" ? null : code;
}

export const COUPON_STATUSES = ["ok", "invalid", "not_started", "expired", "sold_out", "minimum_not_met", "customer_limit"] as const;
export type CouponStatus = (typeof COUPON_STATUSES)[number];

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Mensagem ao comprador. "invalid" cobre código inexistente, pausado, de
 * outra loja e loja sem o recurso no plano: nunca diz qual dos casos é.
 */
export function couponStatusMessage(status: Exclude<CouponStatus, "ok">, minSubtotal?: number): string {
  switch (status) {
    case "invalid":
      return "Cupom inválido. Confira o código.";
    case "not_started":
      return "Este cupom ainda não começou a valer.";
    case "expired":
      return "Este cupom expirou.";
    case "sold_out":
      return "Este cupom esgotou.";
    case "minimum_not_met":
      return minSubtotal !== undefined
        ? `Este cupom vale para compras a partir de ${brl.format(minSubtotal)} em produtos.`
        : "O pedido ainda não atingiu o valor mínimo deste cupom.";
    case "customer_limit":
      return "Você já usou este cupom o número de vezes permitido.";
  }
}

/**
 * Cupom guardado abaixo do mínimo: não é erro, é quanto falta. Ajuda a
 * vender (o comprador sabe o que acrescentar) em vez de parecer recusa.
 */
export function couponMissingMessage(code: string, missing: number): string {
  return `Faltam ${brl.format(Math.max(0.01, Math.round(missing * 100) / 100))} em produtos para usar o cupom ${code}.`;
}

/**
 * O mesmo aviso para cupom de frete grátis abaixo do mínimo, em loja que
 * cobra frete pelo site. Só texto: o frete grátis continua sendo decidido
 * pelo cupom no checkout (vale para entrega com frete, não para retirada).
 */
export function couponFreeShippingMissingMessage(code: string, missing: number): string {
  return `Faltam ${brl.format(Math.max(0.01, Math.round(missing * 100) / 100))} em produtos para ganhar frete grátis com o cupom ${code}.`;
}

/** Erros `coupon_*` levantados pelo checkout (`checkout_cart_secure_v2`) → mensagem ao comprador, ou `null` se não for de cupom. */
export function friendlyCouponError(message: string): string | null {
  const match = /\bcoupon_([a-z_]+)\b/.exec(message);
  if (!match) return null;
  const reason = match[1]!;
  if (reason === "no_shipping") return "Este cupom é de frete grátis, e o pedido não tem frete a pagar.";
  if (reason === "zero_total") return "Este cupom zeraria o pedido. Fale com a loja para combinar o pagamento.";
  if ((COUPON_STATUSES as readonly string[]).includes(reason) && reason !== "ok") {
    return couponStatusMessage(reason as Exclude<CouponStatus, "ok">);
  }
  return couponStatusMessage("invalid");
}

/**
 * Recusas do cupom no envio que a prévia da página também passa a mostrar
 * (não dependem do e-mail nem da entrega escolhida): o checkout relê a
 * página, o resumo perde o desconto e o envio seguinte vai sem o cupom.
 */
const COUPON_REASONS_SEEN_BY_PREVIEW = ["sold_out", "expired", "not_started", "invalid", "minimum_not_met"];

export function couponSubmitRefusal(message: string): { refreshPreview: boolean } | null {
  const match = /\bcoupon_([a-z_]+)\b/.exec(message);
  if (!match) return null;
  return { refreshPreview: COUPON_REASONS_SEEN_BY_PREVIEW.includes(match[1]!) };
}

const emptyToNull = (value: unknown) => (typeof value === "string" && value.trim() === "") || value === undefined ? null : value;

/**
 * Campo numérico do painel no formato brasileiro ("12,5", "1.500,00").
 * Vazio vira `null`; texto que não é número, ou com casas demais, recebe
 * mensagem em português (z.coerce.number transformaria "15,00" em NaN).
 */
function brNumberField(maxDecimals: number) {
  const formatMessage = maxDecimals === 0 ? "Use um número inteiro, como 50." : "Use um número, como 12,5 ou 1.500,00.";
  const decimalsMessage = maxDecimals === 0 ? "Use um número inteiro." : `Use no máximo ${maxDecimals} casas decimais.`;
  return z.preprocess(
    emptyToNull,
    z.union([z.null(), z.number(), z.string()], { message: formatMessage }).transform((value, ctx) => {
      if (value === null || typeof value === "number") return value;
      const parsed = parseBrNumber(value, maxDecimals);
      if (!parsed.ok) {
        ctx.addIssue({ code: "custom", message: parsed.reason === "decimals" ? decimalsMessage : formatMessage });
        return z.NEVER;
      }
      return parsed.value;
    }),
  );
}

const MAX_MONEY = 99_999_999.99;
const positiveInt = () =>
  brNumberField(0).pipe(z.number().int("Use um número inteiro.").positive("Use um número maior que zero.").max(1_000_000, "Use no máximo 1.000.000.").nullable());
const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** Formulário do painel. Datas em data/hora local de São Paulo ("2026-12-31T23:59"); o banco converte. */
export const couponFormSchema = z
  .object({
    code: z
      .string()
      .transform(normalizeCouponCode)
      .refine((code) => COUPON_CODE_PATTERN.test(code), "Use de 3 a 30 letras, números, hífen ou sublinhado, começando por letra ou número."),
    kind: z.enum(["percent", "fixed", "free_shipping"], { message: "Escolha o tipo de desconto." }),
    percentOff: brNumberField(2).pipe(z.number().gt(0, "Use um percentual maior que zero.").max(100, "O percentual vai até 100.").nullable()),
    amountOff: brNumberField(2).pipe(z.number().gt(0, "Use um valor maior que zero.").max(MAX_MONEY, "O valor vai até R$ 99.999.999,99.").nullable()),
    minSubtotal: brNumberField(2)
      .pipe(z.number().min(0, "O mínimo não pode ser negativo.").max(MAX_MONEY, "O mínimo vai até R$ 99.999.999,99.").nullable())
      .transform((value) => value ?? 0),
    startsLocal: z.preprocess(emptyToNull, z.string().regex(LOCAL_DATETIME, "Data de início inválida.").nullable()),
    endsLocal: z.preprocess(emptyToNull, z.string().regex(LOCAL_DATETIME, "Data de fim inválida.").nullable()),
    usageLimit: positiveInt(),
    perCustomerLimit: positiveInt(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "percent" && value.percentOff === null) ctx.addIssue({ code: "custom", path: ["percentOff"], message: "Informe o percentual." });
    if (value.kind === "fixed" && value.amountOff === null) ctx.addIssue({ code: "custom", path: ["amountOff"], message: "Informe o valor do desconto." });
    // Strings no mesmo formato local comparam na ordem certa.
    if (value.startsLocal && value.endsLocal && value.endsLocal <= value.startsLocal) {
      ctx.addIssue({ code: "custom", path: ["endsLocal"], message: "O fim precisa ser depois do início." });
    }
  })
  .transform((value) => ({
    ...value,
    percentOff: value.kind === "percent" ? value.percentOff : null,
    amountOff: value.kind === "fixed" ? value.amountOff : null,
  }));

export type CouponFormInput = z.infer<typeof couponFormSchema>;

/** Alteração de limites no painel: só limite total, limite por cliente e fim. Código, tipo e valor ficam fixos. */
export const couponLimitsSchema = z.object({
  usageLimit: positiveInt(),
  perCustomerLimit: positiveInt(),
  endsLocal: z.preprocess(emptyToNull, z.string().regex(LOCAL_DATETIME, "Data de fim inválida.").nullable()),
});

/** Primeira mensagem de cada campo, para mostrar ao lado do campo. */
export function firstFieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}
