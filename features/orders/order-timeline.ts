/**
 * Linha do tempo do pedido para o comprador (JON-222 visual 5, parte A).
 *
 * Pura: recebe o que o banco já registra (status do pedido, pagamento,
 * mudanças de status com data, volumes da expedição) e devolve as etapas
 * na ordem em que o comprador as vive. Nada é inventado: uma etapa só tem
 * data quando há registro dela, e um volume só aparece quando a loja o
 * criou na expedição.
 */

export type OrderStatus = "PENDING" | "PAID" | "PREPARING" | "SHIPPED" | "DELIVERED" | "CANCELLED";
export type OrderPaymentStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "REFUNDED" | "EXTERNAL";

export interface TimelinePackageInput {
  number: number;
  method: "shipping" | "pickup";
  status: "picking" | "packed" | "shipped" | "ready_for_pickup" | "delivered" | "cancelled";
  carrier: string | null;
  trackingCode: string | null;
  /** Retirada: código de 6 dígitos que a loja confere na entrega. */
  pickupCode: string | null;
  /** Retirada: quando ficou pronto (packed_at). Envio: quando foi fechado. */
  packedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
}

export interface OrderTimelineInput {
  createdAt: string;
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  orderSource: "vexo_checkout" | "whatsapp";
  pickup: boolean;
  /** payments.paid_at (gateway). */
  paidAt: string | null;
  /** Quando o reembolso foi registrado (payments.updated_at com REFUNDED). */
  refundedAt: string | null;
  /** ORDER_STATUS_CHANGED, em ordem: o status novo e quando. */
  statusChanges: { status: string; at: string }[];
  packages: TimelinePackageInput[];
}

export type TimelineStepKey = "received" | "paid" | "preparing" | "shipped" | "ready" | "delivered" | "picked_up" | "cancelled" | "refunded";

export interface TimelineStep {
  key: TimelineStepKey;
  label: string;
  /** done: aconteceu. upcoming: ainda não. stopped: cancelado ou reembolsado (fim da linha). */
  state: "done" | "upcoming" | "stopped";
  /** A etapa mais recente que já aconteceu: o "agora" da linha. */
  latest: boolean;
  at: string | null;
  detail: string | null;
}

export interface TimelinePackage {
  number: number;
  total: number;
  method: "shipping" | "pickup";
  label: string;
  carrier: string | null;
  trackingCode: string | null;
  /** Só enquanto o volume espera a retirada. */
  pickupCode: string | null;
  at: string | null;
}

export interface OrderTimeline {
  steps: TimelineStep[];
  /** Só quando há mais de um volume, código de rastreio para copiar ou código de retirada para mostrar. */
  packages: TimelinePackage[];
}

const LEVEL: Record<Exclude<OrderStatus, "CANCELLED">, number> = { PENDING: 0, PAID: 1, PREPARING: 2, SHIPPED: 3, DELIVERED: 4 };

function lastChange(changes: OrderTimelineInput["statusChanges"], status: string): string | null {
  for (let index = changes.length - 1; index >= 0; index -= 1) {
    if (changes[index]!.status === status) return changes[index]!.at;
  }
  return null;
}

function earliest(values: (string | null)[]): string | null {
  const present = values.filter((value): value is string => value !== null).sort();
  return present[0] ?? null;
}

function latestOf(values: (string | null)[]): string | null {
  const present = values.filter((value): value is string => value !== null).sort();
  return present[present.length - 1] ?? null;
}

/** Nível alcançado (0 recebido … 4 entregue), pelo status do pedido ou pelos volumes, o que estiver mais adiante. */
function reachedLevel(input: OrderTimelineInput, active: TimelinePackageInput[]): number {
  const fromStatus = input.status === "CANCELLED" ? levelBeforeCancel(input) : LEVEL[input.status];
  let fromPackages = 0;
  if (active.length > 0) {
    const allDelivered = active.every((pkg) => pkg.status === "delivered");
    const anyOut = active.some((pkg) => pkg.status === "shipped" || pkg.status === "ready_for_pickup" || pkg.status === "delivered");
    // Volume criado na expedição: o pedido já está em preparação.
    fromPackages = allDelivered ? 4 : anyOut ? 3 : 2;
  }
  const paid = input.paymentStatus === "APPROVED" || input.paymentStatus === "REFUNDED" ? 1 : 0;
  return Math.max(fromStatus, fromPackages, paid);
}

/** Até onde o pedido chegou antes de ser cancelado, pelas mudanças registradas. */
function levelBeforeCancel(input: OrderTimelineInput): number {
  let level = 0;
  for (const change of input.statusChanges) {
    if (change.status in LEVEL) level = Math.max(level, LEVEL[change.status as keyof typeof LEVEL]);
  }
  return level;
}

export function buildOrderTimeline(input: OrderTimelineInput): OrderTimeline {
  const active = input.packages.filter((pkg) => pkg.status !== "cancelled").sort((a, b) => a.number - b.number);
  const pickup = input.pickup || (active.length > 0 && active.every((pkg) => pkg.method === "pickup"));
  const level = reachedLevel(input, active);
  const cancelled = input.status === "CANCELLED";
  const refunded = input.paymentStatus === "REFUNDED";
  const external = input.orderSource === "whatsapp";

  const out = active.filter((pkg) => pkg.status === (pickup ? "ready_for_pickup" : "shipped") || pkg.status === "delivered");
  const delivered = active.filter((pkg) => pkg.status === "delivered");
  const partial = (count: number, verb: string) => (active.length > 1 && count > 0 && count < active.length ? `${count} de ${active.length} volumes ${verb}` : null);

  const definitions: { key: TimelineStepKey; label: string; level: number; at: string | null; detail: string | null }[] = [
    { key: "received", label: "Pedido recebido", level: 0, at: input.createdAt, detail: null },
    {
      key: "paid",
      label: external ? "Pagamento confirmado pela loja" : "Pagamento aprovado",
      level: 1,
      at: input.paidAt ?? lastChange(input.statusChanges, "PAID"),
      detail: null,
    },
    { key: "preparing", label: pickup ? "Separando o pedido" : "Em preparação", level: 2, at: lastChange(input.statusChanges, "PREPARING"), detail: null },
    pickup
      ? {
          key: "ready",
          label: "Pronto para retirada",
          level: 3,
          at: earliest(out.map((pkg) => pkg.packedAt)) ?? lastChange(input.statusChanges, "SHIPPED"),
          detail: partial(out.length, "prontos"),
        }
      : {
          key: "shipped",
          label: "Enviado",
          level: 3,
          at: earliest(out.map((pkg) => pkg.shippedAt)) ?? lastChange(input.statusChanges, "SHIPPED"),
          detail: partial(out.length, "enviados"),
        },
    pickup
      ? {
          key: "picked_up",
          label: "Retirado",
          level: 4,
          at: latestOf(delivered.map((pkg) => pkg.deliveredAt)) ?? lastChange(input.statusChanges, "DELIVERED"),
          detail: partial(delivered.length, "retirados"),
        }
      : {
          key: "delivered",
          label: "Entregue",
          level: 4,
          at: latestOf(delivered.map((pkg) => pkg.deliveredAt)) ?? lastChange(input.statusChanges, "DELIVERED"),
          detail: partial(delivered.length, "entregues"),
        },
  ];

  // Etapa parcial (um de dois volumes entregue) segue "a caminho", com o detalhe de quantos já foram.
  let steps: TimelineStep[] = definitions
    .filter((step) => !cancelled || step.level <= level)
    .map((step) => ({
      key: step.key,
      label: step.label,
      state: step.level <= level ? ("done" as const) : ("upcoming" as const),
      latest: false,
      at: step.level <= level ? step.at : null,
      detail: step.detail,
    }));

  if (cancelled) {
    steps.push({ key: "cancelled", label: "Pedido cancelado", state: "stopped", latest: false, at: lastChange(input.statusChanges, "CANCELLED"), detail: null });
  }
  if (refunded) {
    steps = steps.filter((step) => step.state !== "upcoming");
    steps.push({ key: "refunded", label: "Pagamento reembolsado", state: "stopped", latest: false, at: input.refundedAt, detail: null });
  }

  const lastDone = steps.map((step) => step.state !== "upcoming").lastIndexOf(true);
  if (lastDone >= 0) steps[lastDone] = { ...steps[lastDone]!, latest: true };

  const showPackages = active.length > 1 || active.some((pkg) => pkg.trackingCode || (pkg.status === "ready_for_pickup" && pkg.pickupCode));
  const packages: TimelinePackage[] = showPackages
    ? active.map((pkg) => ({
        number: pkg.number,
        total: active.length,
        method: pkg.method,
        label: packageLabel(pkg),
        carrier: pkg.carrier,
        trackingCode: pkg.status === "shipped" || pkg.status === "delivered" ? pkg.trackingCode : null,
        pickupCode: pkg.status === "ready_for_pickup" ? pkg.pickupCode : null,
        at: pkg.status === "delivered" ? pkg.deliveredAt : pkg.status === "shipped" ? pkg.shippedAt : pkg.status === "ready_for_pickup" ? pkg.packedAt : null,
      }))
    : [];

  return { steps, packages };
}

function packageLabel(pkg: TimelinePackageInput): string {
  if (pkg.method === "pickup") {
    if (pkg.status === "delivered") return "Retirado";
    if (pkg.status === "ready_for_pickup") return "Pronto para retirada";
    return "Em separação";
  }
  if (pkg.status === "delivered") return "Entregue";
  if (pkg.status === "shipped") return "Enviado";
  if (pkg.status === "packed") return "Embalado";
  return "Em separação";
}
