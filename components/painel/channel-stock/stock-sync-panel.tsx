"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import { setStockPublishAction, setStockSyncAction } from "@/features/sales-channels/stock-actions";
import type { StockDivergenceView, StockPublishView } from "@/features/sales-channels/stock-data";
import { StockDivergences } from "./stock-divergences";
import type { SalesChannel } from "@/lib/sales-channels/types";
import { formatBrasilia } from "@/lib/date/brasilia";

export interface StockSyncPanelProps {
  channel: SalesChannel;
  connectionId: string;
  connected: boolean;
  canManage: boolean;
  activations: { id: string; startedAt: string; startedByName: string | null; endedAt: string | null; endedByName: string | null }[];
  attention: { pending: number; review: number };
  /** Envio do estoque da VEXO para o canal (desligado por padrão). */
  publish?: StockPublishView | null;
  /** O servidor tem a variável que libera os envios. */
  publishAvailable?: boolean;
  /** Conferência de saldo: anúncios divergentes. */
  divergences?: StockDivergenceView[] | null;
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return formatBrasilia(value, "dateTime");
}

/**
 * Ativação explícita, por conexão, da atualização do estoque local pelas
 * vendas do canal. Sem retroatividade: só vendas confirmadas no canal a
 * partir da ativação movimentam o saldo.
 */
export function StockSyncPanel({ channel, connectionId, connected, canManage, activations, attention, publish, publishAvailable = false, divergences = null }: StockSyncPanelProps) {
  const router = useRouter();
  const label = CHANNEL_LABELS[channel];
  const titleId = `estoque-canal-titulo-${channel}`;
  const open = activations.find((a) => a.endedAt === null) ?? null;
  const enabled = open !== null;

  return (
    <section
      aria-labelledby={titleId}
      className="flex scroll-mt-24 flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5 target:ring-2 target:ring-warning/60"
      id={`estoque-${channel}`}
    >
      <div className="flex flex-col gap-1">
        <h2 className="font-headline text-title-lg text-on-surface" id={titleId}>
          Atualização do estoque local — {label}
        </h2>
        <p className="font-body text-body-sm text-on-surface-variant">
          Quando ativa, cada venda paga e vinculada ao catálogo baixa o saldo da Only Seller uma única vez. Vendas confirmadas no canal antes da ativação ou
          durante uma pausa não movimentam o estoque. Esta opção só mexe no saldo da Only Seller; enviar o saldo ao {label} é a opção separada, logo abaixo.
        </p>
      </div>

      <p className="font-body text-body-md text-on-surface" data-channel={channel} data-testid="stock-sync-state" role="status">
        {enabled ? `Ativa desde ${formatDateTime(open.startedAt)}${open.startedByName ? ` (por ${open.startedByName})` : ""}.` : activations.length > 0 ? "Pausada." : "Desativada."}
      </p>

      {attention.pending + attention.review > 0 ? (
        <Link className="w-fit font-label text-label-md text-primary underline-offset-4 hover:underline" href={`/painel/pedidos?canal=marketplaces&stock=attention&channel=${channel}`}>
          {attention.pending} pedido(s) precisam de ação · {attention.review} em revisão
        </Link>
      ) : null}

      {canManage ? (
        <ConfirmDialog
          confirmLabel={enabled ? "Pausar" : "Ativar"}
          description={
            enabled
              ? "Vendas confirmadas no canal durante a pausa não vão baixar o estoque, nem depois de reativar. Pendências e revisões existentes são mantidas."
              : "Confira o estoque da Only Seller antes de ativar. Só vendas confirmadas no canal a partir de agora baixam o saldo; pedidos anteriores não são descontados."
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
                enabled ? "border border-outline-variant/50 text-on-surface hover:border-primary/50" : "bg-primary-container text-on-primary-container hover:brightness-110"
              }`}
            >
              {enabled ? "Pausar atualização de estoque" : "Ativar atualização de estoque"}
            </span>
          }
        />
      ) : (
        <p className="font-body text-body-sm text-on-surface-variant">Sua função pode ver esta configuração, mas não alterá-la.</p>
      )}

      {publish ? (
        <div className="flex flex-col gap-2 border-t border-surface-container-highest pt-4" data-testid="stock-publish">
          <h3 className="font-label text-label-lg text-on-surface">Enviar o estoque da Only Seller para o {label}</h3>
          <p className="font-body text-body-sm text-on-surface-variant">
            Quando ligado, cada mudança de saldo na Only Seller (venda em qualquer canal, PDV, ajuste) atualiza a quantidade dos anúncios vinculados no {label}.
            Sempre o valor mais recente; saldo zerado vai primeiro.
          </p>
          <p className="font-body text-body-md text-on-surface" data-state={publish.enabled ? "on" : "off"} data-testid="stock-publish-state" role="status">
            {publish.enabled
              ? publishAvailable
                ? `Ligado · ${publish.pending} na fila · ${publish.confirmed} confirmado(s) · última confirmação ${formatDateTime(publish.lastConfirmedAt)}`
                : `Ligado, aguardando a Only Seller liberar os envios neste ambiente · ${publish.pending} na fila`
              : "Desligado. Nenhuma quantidade é enviada ao canal."}
          </p>
          {publish.enabled && publish.blocked + publish.failed > 0 ? (
            <p className="font-body text-body-sm text-warning" role="status">
              {publish.blocked} anúncio(s) recusaram a atualização e {publish.failed} aguardam nova tentativa. O estoque desses anúncios pode estar
              desatualizado no {label}.
            </p>
          ) : null}
          {!publish.enabled && publish.preview ? (
            <p className="font-body text-body-sm text-on-surface-variant" data-testid="stock-publish-preview">
              Prévia: {publish.preview.linked} anúncio(s) vinculado(s) · {publish.preview.willChange} mudam de quantidade · {publish.preview.toZero} vão a zero
              {publish.preview.untracked > 0 ? ` · ${publish.preview.untracked} sem controle de estoque na Only Seller (ficam de fora)` : ""}
              {publish.preview.unknownChannelStock > 0 ? ` · ${publish.preview.unknownChannelStock} sem leitura recente do canal` : ""}.
              {channel === "tiktokshop" && publish.preview.toZero > 0 ? " O TikTok Shop não aceita quantidade zero pela API: desative esses SKUs no canal." : ""}
              {channel === "mercadolivre" ? " Anúncios no Full têm o estoque gerido pelo Mercado Livre e não são alterados." : ""}
            </p>
          ) : null}
          {canManage ? (
            <ConfirmDialog
              confirmLabel={publish.enabled ? "Desligar" : "Ligar"}
              description={
                publish.enabled
                  ? "A Only Seller para de enviar quantidades a este canal. O que já foi enviado continua no canal."
                  : `Confira os vínculos e o estoque da Only Seller antes de ligar: a quantidade de cada anúncio vinculado no ${label} será substituída pelo saldo da Only Seller.`
              }
              onConfirm={async () => {
                const result = await setStockPublishAction({ connectionId, enabled: !publish.enabled });
                return result.ok ? { status: "success" } : { status: "error", message: result.error };
              }}
              onConfirmed={() => router.refresh()}
              title={publish.enabled ? "Desligar envio de estoque" : "Ligar envio de estoque"}
              trigger={
                <span
                  aria-disabled={!publish.enabled && !connected}
                  className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
                >
                  {publish.enabled ? "Desligar envio de estoque" : "Ligar envio de estoque"}
                </span>
              }
            />
          ) : null}
        </div>
      ) : null}

      {divergences ? (
        <div className="flex flex-col gap-2 border-t border-surface-container-highest pt-4">
          <h3 className="font-label text-label-lg text-on-surface">Conferência de saldo</h3>
          <StockDivergences canManage={canManage} channel={channel} connectionId={connectionId} items={divergences} />
        </div>
      ) : null}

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
