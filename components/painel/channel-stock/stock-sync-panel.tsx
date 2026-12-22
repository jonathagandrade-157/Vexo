"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import { setStockSyncAction } from "@/features/sales-channels/stock-actions";
import type { SalesChannel } from "@/lib/sales-channels/types";

export interface StockSyncPanelProps {
  channel: SalesChannel;
  connectionId: string;
  connected: boolean;
  canManage: boolean;
  activations: { id: string; startedAt: string; startedByName: string | null; endedAt: string | null; endedByName: string | null }[];
  attention: { pending: number; review: number };
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

/**
 * Ativação explícita, por conexão, da atualização do estoque local pelas
 * vendas do canal. Sem retroatividade: só vendas confirmadas no canal a
 * partir da ativação movimentam o saldo.
 */
export function StockSyncPanel({ channel, connectionId, connected, canManage, activations, attention }: StockSyncPanelProps) {
  const router = useRouter();
  const label = CHANNEL_LABELS[channel];
  const titleId = `estoque-canal-titulo-${channel}`;
  const open = activations.find((a) => a.endedAt === null) ?? null;
  const enabled = open !== null;

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5">
      <div className="flex flex-col gap-1">
        <h2 className="font-headline text-title-lg text-on-surface" id={titleId}>
          Atualização do estoque local — {label}
        </h2>
        <p className="font-body text-body-sm text-on-surface-variant">
          Quando ativa, cada venda paga e vinculada ao catálogo baixa o saldo do VEXO uma única vez. Vendas confirmadas no canal antes da ativação ou
          durante uma pausa não movimentam o estoque. Nada é alterado no {label}.
        </p>
      </div>

      <p className="font-body text-body-md text-on-surface" data-channel={channel} data-testid="stock-sync-state" role="status">
        {enabled ? `Ativa desde ${formatDateTime(open.startedAt)}${open.startedByName ? ` (por ${open.startedByName})` : ""}.` : activations.length > 0 ? "Pausada." : "Desativada."}
      </p>

      {attention.pending + attention.review > 0 ? (
        <Link className="w-fit font-label text-label-md text-primary underline-offset-4 hover:underline" href={`/painel/canais/pedidos?stock=attention&channel=${channel}`}>
          {attention.pending} pedido(s) precisam de ação · {attention.review} em revisão
        </Link>
      ) : null}

      {canManage ? (
        <ConfirmDialog
          confirmLabel={enabled ? "Pausar" : "Ativar"}
          description={
            enabled
              ? "Vendas confirmadas no canal durante a pausa não vão baixar o estoque, nem depois de reativar. Pendências e revisões existentes são mantidas."
              : "Confira o estoque do VEXO antes de ativar. Só vendas confirmadas no canal a partir de agora baixam o saldo; pedidos anteriores não são descontados."
          }
          onConfirm={async () => {
            const result = await setStockSyncAction({ connectionId, enabled: !enabled });
            return result.ok ? { status: "success" } : { status: "error", message: result.error };
          }}
          onConfirmed={() => router.refresh()}
          title={enabled ? "Pausar atualização de estoque" : "Ativar atualização de estoque"}
          trigger={
            <span
              aria-disabled={!enabled && !connected}
              className={`w-fit rounded-lg px-5 py-2.5 font-label text-label-md transition-colors ${
                enabled ? "border border-outline-variant/50 text-on-surface hover:border-primary/50" : "bg-primary-container text-on-primary-container hover:bg-[#8B5CF6]"
              }`}
            >
              {enabled ? "Pausar atualização de estoque" : "Ativar atualização de estoque"}
            </span>
          }
        />
      ) : (
        <p className="font-body text-body-sm text-on-surface-variant">Sua função pode ver esta configuração, mas não alterá-la.</p>
      )}

      {activations.length > 0 ? (
        <details className="font-body text-body-sm text-on-surface-variant">
          <summary className="cursor-pointer">Histórico de ativações</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {activations.map((a) => (
              <li key={a.id}>
                {formatDateTime(a.startedAt)} → {a.endedAt ? formatDateTime(a.endedAt) : "em vigor"}
                {a.startedByName ? ` · ativada por ${a.startedByName}` : ""}
                {a.endedByName ? ` · pausada por ${a.endedByName}` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
