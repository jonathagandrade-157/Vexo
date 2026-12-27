import { isCouponCodeFormat, normalizeCouponCode } from "./coupon-rules";

/**
 * JON-222 Vendas 1 — link que aplica o cupom.
 *
 * `/loja/<loja>/cupom/<CÓDIGO>` com destino opcional (`?produto=<slug>` ou
 * `?categoria=<slug>`). Abrir o link não grava nada no banco nem gasta
 * tentativa: o código fica num cookie httpOnly daquela loja, de curta
 * duração, e é aplicado (com a conferência e o limitador de sempre) quando
 * um produto entra no carrinho. O destino é sempre montado aqui a partir de
 * um slug validado, nunca copiado da URL: o link não serve para redirecionar
 * para fora da loja.
 */

/** 48 horas: tempo de abrir o link, olhar a loja e voltar depois. */
export const PENDING_COUPON_MAX_AGE_SECONDS = 60 * 60 * 48;
/** O aviso de cupom do link que não entrou some sozinho. */
export const COUPON_NOTICE_MAX_AGE_SECONDS = 60 * 15;

export function pendingCouponCookieName(storeSlug: string): string {
  return `vexo_cupom_${storeSlug}`;
}

export function couponNoticeCookieName(storeSlug: string): string {
  return `vexo_cupom_aviso_${storeSlug}`;
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;

export type CouponLinkTarget = { kind: "home" } | { kind: "product"; slug: string } | { kind: "category"; slug: string };

/** Destino do link. Slug fora do formato vira o início da loja (nunca um caminho livre). */
export function parseCouponLinkTarget(params: URLSearchParams): CouponLinkTarget {
  const product = params.get("produto");
  if (product && SLUG.test(product)) return { kind: "product", slug: product };
  const category = params.get("categoria");
  if (category && SLUG.test(category)) return { kind: "category", slug: category };
  return { kind: "home" };
}

/** Caminho interno da loja para onde o link leva. */
export function couponLinkTargetPath(storeSlug: string, target: CouponLinkTarget, options: { customDomain?: boolean } = {}): string {
  // No domínio próprio da loja o proxy reescreve "/produto/x" para "/loja/<loja>/produto/x": o endereço fica limpo.
  const base = options.customDomain ? "" : `/loja/${encodeURIComponent(storeSlug)}`;
  if (target.kind === "product") return `${base}/produto/${target.slug}`;
  if (target.kind === "category") return `${base || "/"}?categoria=${target.slug}`;
  return base || "/";
}

/** Link para divulgar (painel, "Copiar link"). */
export function buildCouponLink(origin: string, storeSlug: string, code: string, target: CouponLinkTarget, options: { customDomain?: boolean } = {}): string {
  const base = options.customDomain ? "" : `/loja/${encodeURIComponent(storeSlug)}`;
  const url = new URL(`${base}/cupom/${encodeURIComponent(normalizeCouponCode(code))}`, origin);
  if (target.kind === "product") url.searchParams.set("produto", target.slug);
  if (target.kind === "category") url.searchParams.set("categoria", target.slug);
  return url.toString();
}

/** Código guardado no cookie; qualquer coisa fora do formato é ignorada. */
export function readPendingCouponCode(raw: string | undefined): string | null {
  if (!raw) return null;
  const code = normalizeCouponCode(raw);
  return isCouponCodeFormat(code) ? code : null;
}

/** Cupom do link que não entrou no carrinho, e o motivo (mostrado no carrinho). */
export interface CouponNotice {
  code: string;
  message: string;
  /** Cupom que já estava aplicado e continua. */
  kept: string | null;
}

export function serializeCouponNotice(notice: CouponNotice): string {
  return JSON.stringify({ c: notice.code, m: notice.message.slice(0, 200), k: notice.kept });
}

export function parseCouponNotice(raw: string | undefined): CouponNotice | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { c?: unknown; m?: unknown; k?: unknown };
    const code = typeof value.c === "string" ? readPendingCouponCode(value.c) : null;
    if (!code || typeof value.m !== "string") return null;
    const kept = typeof value.k === "string" ? readPendingCouponCode(value.k) : null;
    return { code, message: value.m.slice(0, 200), kept };
  } catch {
    return null;
  }
}

/** Texto do aviso no carrinho. */
export function couponNoticeText(notice: CouponNotice): string {
  const base = `O cupom ${notice.code} do link não entrou: ${notice.message}`;
  return notice.kept ? `${base} O cupom ${notice.kept} continua aplicado.` : base;
}

/**
 * Erro do campo do cupom num envio sem JavaScript: a ação termina em 303
 * (features/storefront/native-form.ts) e a mensagem atravessa o redirect
 * neste cookie curto, lido pela página de destino.
 */
export const COUPON_FIELD_ERROR_MAX_AGE_SECONDS = 60;

export function couponFieldErrorCookieName(storeSlug: string): string {
  return `vexo_cupom_erro_${storeSlug}`;
}

export interface CouponFieldError {
  message: string;
  code: string;
}

export function serializeCouponFieldError(error: CouponFieldError): string {
  return JSON.stringify({ m: error.message.slice(0, 200), c: error.code.slice(0, 30) });
}

export function parseCouponFieldError(raw: string | undefined): CouponFieldError | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { m?: unknown; c?: unknown };
    if (typeof value.m !== "string" || !value.m) return null;
    return { message: value.m.slice(0, 200), code: typeof value.c === "string" ? value.c.slice(0, 30) : "" };
  } catch {
    return null;
  }
}
