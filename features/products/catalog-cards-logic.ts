import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import { describePublishError } from "@/features/sales-channels/stock-schema";
import { SALES_CHANNELS, type ConnectionStatus, type SalesChannel } from "@/lib/sales-channels/types";

/**
 * JON-222 etapa 6 — estado de cada canal no card do produto, só com dados
 * que a VEXO já tem: vínculo do anúncio, fila de envio de estoque e o
 * último saldo lido do canal. Quando um dado não existe, o card diz isso
 * ("o canal ainda não informou o saldo"), sem supor que está em dia.
 */

export type ChannelCardState =
  | "synced"
  | "sending"
  | "divergent"
  | "failed"
  | "blocked"
  | "unknown"
  | "not_linked"
  | "not_verified"
  | "publish_off"
  | "reconnect"
  | "no_access";

export interface ChannelLinkRow {
  productId: string;
  publishStatus: string | null;
  lastErrorCode: string | null;
  vexoQuantity: number | null;
  channelQuantity: number | null;
  confirmedQuantity: number | null;
  divergent: boolean;
}

export interface ChannelConnectionInfo {
  id: string;
  channel: SalesChannel;
  status: ConnectionStatus;
  publishEnabled: boolean;
  /** `null` = sem permissão para ler os vínculos deste canal. */
  rows: ChannelLinkRow[] | null;
  /** A consulta devolve no máximo 200 vínculos por canal. */
  truncated: boolean;
}

export interface ChannelCardStatus {
  connectionId: string;
  channel: SalesChannel;
  channelLabel: string;
  state: ChannelCardState;
  label: string;
  detail: string | null;
  /** Precisa de ação do lojista (vira a ação principal do card). */
  attention: boolean;
  links: number;
}

/** Ordem de gravidade: o primeiro desta lista vence quando um produto tem vários anúncios no canal. */
const SEVERITY: ChannelCardState[] = ["reconnect", "blocked", "failed", "divergent", "sending", "unknown", "publish_off", "synced"];
const ATTENTION: ReadonlySet<ChannelCardState> = new Set(["reconnect", "blocked", "failed", "divergent"]);

function stateOfRow(row: ChannelLinkRow, publishEnabled: boolean): ChannelCardState {
  if (row.publishStatus === "blocked") return "blocked";
  if (row.publishStatus === "failed") return "failed";
  if (row.divergent) return "divergent";
  if (row.publishStatus === "pending" || row.publishStatus === "sending") return "sending";
  if (!publishEnabled) return "publish_off";
  if (row.channelQuantity === null && row.confirmedQuantity === null) return "unknown";
  return "synced";
}

function worst(states: ChannelCardState[]): ChannelCardState {
  return SEVERITY.find((s) => states.includes(s)) ?? "synced";
}

export function channelStatusFor(productId: string, conn: ChannelConnectionInfo): ChannelCardStatus {
  const base = { connectionId: conn.id, channel: conn.channel, channelLabel: CHANNEL_LABELS[conn.channel] };
  if (conn.rows === null) {
    return { ...base, state: "no_access", label: "Sem acesso", detail: "Sua função não vê os canais de venda.", attention: false, links: 0 };
  }
  const rows = conn.rows.filter((r) => r.productId === productId);
  if (rows.length === 0) {
    // Lista do canal cortada em 200 vínculos: o produto pode ter anúncio fora dela. Não afirma "Sem anúncio".
    if (conn.truncated) {
      return {
        ...base,
        state: "not_verified",
        label: "Não verificado",
        detail: "Lista do canal incompleta (mais de 200 anúncios): confira em Canais.",
        attention: false,
        links: 0,
      };
    }
    return { ...base, state: "not_linked", label: "Sem anúncio", detail: null, attention: false, links: 0 };
  }
  if (conn.status === "needs_reconnection") {
    return { ...base, state: "reconnect", label: "Reconectar", detail: "O canal pediu nova autorização.", attention: true, links: rows.length };
  }
  const state = worst(rows.map((r) => stateOfRow(r, conn.publishEnabled)));
  const pick = rows.find((r) => stateOfRow(r, conn.publishEnabled) === state)!;
  const quantities = (r: ChannelLinkRow) => `Only Seller ${r.vexoQuantity ?? "—"} · canal ${r.channelQuantity ?? "—"}`;
  const text: Record<Exclude<ChannelCardState, "not_linked" | "not_verified" | "reconnect" | "no_access">, { label: string; detail: string | null }> = {
    blocked: { label: "Envio recusado", detail: describePublishError(pick.lastErrorCode) },
    failed: { label: "Envio falhou", detail: describePublishError(pick.lastErrorCode) },
    divergent: { label: "Saldo diferente", detail: quantities(pick) },
    sending: { label: "Enviando saldo", detail: null },
    unknown: { label: "Saldo não informado", detail: "O canal ainda não informou o saldo deste anúncio." },
    publish_off: { label: "Envio desligado", detail: "O envio automático de estoque está desligado para este canal." },
    synced: { label: "Em dia", detail: `Canal com ${pick.confirmedQuantity ?? pick.channelQuantity}` },
  };
  return { ...base, state, ...text[state as keyof typeof text], attention: ATTENTION.has(state), links: rows.length };
}

export type PrimaryAction = { kind: "review"; channel: SalesChannel; label: string; href: string } | { kind: "open"; label: string };

/** A ação que resolve a pendência mais grave; sem pendência, abrir o produto. */
export function primaryActionFor(statuses: ChannelCardStatus[]): PrimaryAction {
  const pending = statuses
    .filter((s) => s.attention)
    .sort((a, b) => SEVERITY.indexOf(a.state) - SEVERITY.indexOf(b.state) || SALES_CHANNELS.indexOf(a.channel) - SALES_CHANNELS.indexOf(b.channel));
  const first = pending[0];
  if (!first) return { kind: "open", label: "Abrir" };
  return { kind: "review", channel: first.channel, label: `Revisar pendência ${first.channel === "shopee" ? "da" : "do"} ${first.channelLabel}`, href: `/painel/canais#estoque-${first.channel}` };
}

export interface BatchItemResult {
  id: string;
  name: string;
  ok: boolean;
  message?: string;
}

/** Texto do resultado de uma ação em lote, com a falha parcial explícita. */
export function describeBatchResult(results: BatchItemResult[], verb: string): string {
  const failed = results.filter((r) => !r.ok);
  const done = results.length - failed.length;
  const singular = verb.replace(/s$/, "");
  if (failed.length === 0) return done === 1 ? `1 produto ${singular}.` : `${done} produtos ${verb}.`;
  if (done === 0) return `Nenhum produto ${singular}. ${failed.map((f) => `${f.name}: ${f.message}`).join(" · ")}`;
  return `${done} de ${results.length} ${verb}. Não foi possível: ${failed.map((f) => `${f.name} (${f.message})`).join(" · ")}`;
}
