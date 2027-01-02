/** Tipos compartilhados entre as ações de cupom (servidor) e os campos (navegador). */

export type CouponKind = "percent" | "fixed" | "free_shipping";

/** Cupom gravado no carrinho, já conferido contra o subtotal atual. */
export interface AppliedCouponView {
  code: string;
  /** false: o cupom deixou de valer para este carrinho (`warning` diz por quê). */
  ok: boolean;
  kind: CouponKind | null;
  /** Desconto nos produtos (0 no frete grátis). */
  discount: number;
  warning: string | null;
  /** "neutral": falta valor para o mínimo (o cupom fica guardado). "error": inválido, vencido, esgotado ou fora da entrega. */
  tone?: "neutral" | "error";
}

/** `code` no erro: o que a pessoa digitou, para o campo não se apagar junto com a mensagem. */
export type CouponFieldState =
  | { status: "idle" }
  | { status: "error"; message: string; code?: string }
  | { status: "applied"; message: string }
  | { status: "removed" };

export const COUPON_FIELD_IDLE: CouponFieldState = { status: "idle" };
