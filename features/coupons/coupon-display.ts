import { brasiliaLocalInput } from "@/lib/date/brasilia";

import type { CouponKind } from "./coupon-view";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const percent = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });

export function couponValueLabel(kind: CouponKind, percentOff: number | null, amountOff: number | null): string {
  if (kind === "percent") return `${percent.format(percentOff ?? 0)}% de desconto`;
  if (kind === "fixed") return `${brl.format(amountOff ?? 0)} de desconto`;
  return "Frete grátis";
}

export type CouponDisplayState = "active" | "paused" | "scheduled" | "expired" | "sold_out";

export const COUPON_STATE_LABEL: Record<CouponDisplayState, string> = {
  active: "Ativo",
  paused: "Pausado",
  scheduled: "Agendado",
  expired: "Encerrado",
  sold_out: "Esgotado",
};

/** O que o comprador encontraria agora. Pausado vence tudo; depois prazo e limite. */
export function couponDisplayState(
  coupon: { status: "active" | "paused"; startsAt: string | null; endsAt: string | null; usageLimit: number | null; usesCount: number },
  now: Date = new Date(),
): CouponDisplayState {
  if (coupon.status === "paused") return "paused";
  if (coupon.endsAt && now >= new Date(coupon.endsAt)) return "expired";
  if (coupon.startsAt && now < new Date(coupon.startsAt)) return "scheduled";
  if (coupon.usageLimit !== null && coupon.usesCount >= coupon.usageLimit) return "sold_out";
  return "active";
}

/** Valor para <input type="datetime-local"> no horário de Brasília (o mesmo que o banco usa para ler). */
export const toBrasiliaLocalInput = brasiliaLocalInput;
