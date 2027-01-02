/**
 * JON-222 visual 1 — frete de um pedido JÁ GRAVADO, num só lugar
 * (confirmação, painel, e-mail e mensagem do WhatsApp). Só apresentação:
 * nenhum valor muda.
 *
 * - valor > 0: o preço gravado;
 * - 0 com modalidade gravada (`shipping_method`): "Grátis";
 * - sem modalidade gravada (loja sem frete no checkout): a combinar, e a
 *   linha final vira "Total sem frete" (o total segue o valor gravado).
 */
export type RecordedShippingAudience = "buyer" | "merchant";

export interface RecordedShippingDisplay {
  shippingText: string;
  totalLabel: "Total" | "Total sem frete";
}

const TO_AGREE: Record<RecordedShippingAudience, string> = {
  buyer: "A combinar com a loja",
  merchant: "A combinar com o cliente",
};

export function recordedShippingDisplay(
  order: { shippingTotal: number; shippingMethod: string | null | undefined },
  audience: RecordedShippingAudience,
  formatPrice: (value: number) => string,
): RecordedShippingDisplay {
  if (order.shippingTotal > 0) return { shippingText: formatPrice(order.shippingTotal), totalLabel: "Total" };
  if (order.shippingMethod && order.shippingMethod.trim() !== "") return { shippingText: "Grátis", totalLabel: "Total" };
  return { shippingText: TO_AGREE[audience], totalLabel: "Total sem frete" };
}

/**
 * F-1a — modalidade gravada com a zona atendida ("Motoboy · Centro"), a mesma em confirmação, acompanhamento, mensagem do
 * WhatsApp, e-mail e painel. Sem zona (retirada, Melhor Envio, entrega própria antiga), é só o nome da modalidade.
 */
export function recordedDeliveryLabel(method: string | null | undefined, zone: string | null | undefined): string | null {
  const name = method?.trim();
  if (!name) return null;
  const z = zone?.trim();
  return z ? `${name} · ${z}` : name;
}

/** F-1b — dia e faixa da entrega agendada, gravados no pedido. Um só formato em confirmação, acompanhamento, e-mail, WhatsApp e painel. */
export interface RecordedDeliverySchedule {
  /** "YYYY-MM-DD" (dia em Brasília). */
  date: string;
  start: string;
  end: string;
}

const SCHEDULE_WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

/** "quinta, 05/03/2027 · 09:00 às 12:00". Aceita hora do banco com segundos ("09:00:00"). Dado torto devolve null (nada a mostrar). */
export function recordedScheduleLabel(schedule: RecordedDeliverySchedule | null | undefined): string | null {
  if (!schedule) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(schedule.date);
  const hhmm = (t: string) => /^(\d{2}:\d{2})/.exec(t)?.[1] ?? null;
  const start = hhmm(schedule.start);
  const end = hhmm(schedule.end);
  if (!m || !start || !end) return null;
  const weekday = SCHEDULE_WEEKDAYS[new Date(`${schedule.date}T12:00:00Z`).getUTCDay()];
  return `${weekday}, ${m[3]}/${m[2]}/${m[1]} · ${start} às ${end}`;
}
