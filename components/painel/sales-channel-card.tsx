"use client";

import { useActionState } from "react";
import { Icon } from "@/components/ui/icon";
import { useFormStatus } from "react-dom";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import Link from "next/link";

import {
  connectMercadoLivreAction,
  connectShopeeAction,
  connectTikTokShopAction,
  disconnectSalesChannelAction,
  syncSalesChannelNowAction,
  syncShopeeCatalogAction,
  syncTikTokShopCatalogAction,
} from "@/features/sales-channels/actions";
import { describeSalesChannelError, initialSalesChannelActionState } from "@/features/sales-channels/schema";
import type { ConnectionStatus, ConnectionSyncStatus } from "@/lib/sales-channels/types";
import { formatBrasilia } from "@/lib/date/brasilia";
import { connectHint, stockSendState } from "@/features/sales-channels/channel-copy";

type CardChannel = "mercadolivre" | "shopee" | "tiktokshop";

const COPY: Record<CardChannel, { name: string; account: string; notConfigured: string }> = {
  mercadolivre: {
    name: "Mercado Livre",
    account: "Conta",
    notConfigured:
      "A Only Seller ainda não configurou o aplicativo do Mercado Livre neste ambiente. A conexão fica disponível assim que as credenciais do aplicativo forem cadastradas.",
  },
  shopee: {
    name: "Shopee",
    account: "Loja",
    notConfigured:
      "A Only Seller ainda não configurou o aplicativo da Shopee neste ambiente. A conexão depende do aplicativo aprovado na Shopee Open Platform e das credenciais cadastradas.",
  },
  tiktokshop: {
    name: "TikTok Shop",
    account: "Loja",
    notConfigured:
      "A Only Seller ainda não configurou o aplicativo do TikTok Shop neste ambiente. A conexão depende do aplicativo de parceiro aprovado e das credenciais cadastradas.",
  },
};

const CONNECT_ACTIONS = {
  mercadolivre: connectMercadoLivreAction,
  shopee: connectShopeeAction,
  tiktokshop: connectTikTokShopAction,
} as const;

const CATALOG_ACTIONS = {
  shopee: syncShopeeCatalogAction,
  tiktokshop: syncTikTokShopCatalogAction,
} as const;

export interface SalesChannelCardProps {
  channel: CardChannel;
  configured: boolean;
  canManage: boolean;
  connection: {
    status: ConnectionStatus;
    accountName: string | null;
    maskedAccountId: string;
    connectedAt: string;
    syncStatus: ConnectionSyncStatus;
    lastSyncStartedAt: string | null;
    lastSuccessfulSyncAt: string | null;
    lastSyncErrorCode: string | null;
  } | null;
  /** Estado real do envio de saldo desta conexão (opção da conexão e chave do servidor). */
  stockSend?: { optionEnabled: boolean; available: boolean } | null;
  /** Leitura do catálogo de anúncios (Shopee e TikTok Shop). */
  catalog?: { syncedAt: string | null; listings: number; errorCode: string | null } | null;
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return formatBrasilia(value, "dateTime");
}

const SYNC_STATUS_LABEL: Record<ConnectionSyncStatus, string> = {
  never: "Ainda não sincronizado",
  running: "Sincronizando…",
  succeeded: "Concluída",
  failed: "Falhou",
  partial: "Parcial — continua automaticamente",
};

function PendingButton({ idle, busy, disabled, variant = "primary" }: { idle: string; busy: string; disabled?: boolean; variant?: "primary" | "outline" }) {
  const { pending } = useFormStatus();
  const styles =
    variant === "primary"
      ? "bg-primary-container text-on-primary-container hover:brightness-110"
      : "border border-outline-variant/50 text-on-surface hover:border-primary/50";
  return (
    <button
      className={`rounded-lg px-5 py-2.5 font-label text-label-md transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${styles}`}
      disabled={disabled || pending}
      type="submit"
    >
      {pending ? busy : idle}
    </button>
  );
}

function StatusPill({ status }: { status: ConnectionStatus | "not_connected" | "unavailable" }) {
  const map = {
    connected: { label: "Conectado", dot: "bg-emerald-400", text: "text-emerald-400" },
    needs_reconnection: { label: "Reconexão necessária", dot: "bg-amber-400", text: "text-amber-400" },
    disconnected: { label: "Desconectado", dot: "bg-on-surface-variant", text: "text-on-surface-variant" },
    not_connected: { label: "Não conectado", dot: "bg-on-surface-variant", text: "text-on-surface-variant" },
    unavailable: { label: "Indisponível neste ambiente", dot: "bg-on-surface-variant", text: "text-on-surface-variant" },
  }[status];
  return (
    <p className={`flex items-center gap-1.5 font-body text-body-sm ${map.text}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${map.dot}`} />
      {map.label}
    </p>
  );
}

/**
 * Card de um canal com conexão OAuth. Nunca mostra token: só o nome da
 * conta/loja, o id mascarado e o estado da sincronização. "Conectado" só
 * aparece depois que o callback validou a conta autorizada e gravou a
 * conexão.
 */
export function SalesChannelCard({ channel, configured, canManage, connection, catalog, stockSend }: SalesChannelCardProps) {
  const copy = COPY[channel];
  const [connectState, connectAction] = useActionState(CONNECT_ACTIONS[channel], initialSalesChannelActionState);
  const [syncState, syncAction] = useActionState(syncSalesChannelNowAction, initialSalesChannelActionState);
  const [catalogState, catalogAction] = useActionState(
    channel === "mercadolivre" ? syncShopeeCatalogAction : CATALOG_ACTIONS[channel],
    initialSalesChannelActionState,
  );

  const active = connection && connection.status !== "disconnected" ? connection : null;
  const send = active && stockSend ? stockSendState(stockSend) : null;
  const pill = !configured && !active ? "unavailable" : active ? active.status : "not_connected";

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-outline-variant/20 bg-surface-container-low p-6" data-channel={channel}>
      <div className="flex items-center gap-3">
        <Icon className={active?.status === "connected" ? "text-primary" : "text-on-surface-variant"} name="storefront" size={24} />
        <div>
          <p className="font-label text-label-md text-on-surface">{copy.name}</p>
          <StatusPill status={pill} />
        </div>
      </div>

      {active ? (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 font-body text-body-sm text-on-surface-variant sm:grid-cols-2">
          <dt>{copy.account}</dt>
          <dd className="text-on-surface sm:text-right">
            {active.accountName ?? "—"} <span className="text-on-surface-variant">({active.maskedAccountId})</span>
          </dd>
          <dt>Conectado em</dt>
          <dd className="text-on-surface sm:text-right">{formatDateTime(active.connectedAt)}</dd>
          <dt>Sincronização</dt>
          <dd className="text-on-surface sm:text-right">{SYNC_STATUS_LABEL[active.syncStatus]}</dd>
          <dt>Última sincronização concluída</dt>
          <dd className="text-on-surface sm:text-right">{formatDateTime(active.lastSuccessfulSyncAt)}</dd>
          {send ? (
            <>
              <dt>Envio de saldo</dt>
              <dd className="text-on-surface sm:text-right" data-state={send.key} data-testid="channel-stock-send">
                {send.text}
              </dd>
            </>
          ) : null}
          {catalog ? (
            <>
              <dt>Anúncios lidos</dt>
              <dd className="text-on-surface sm:text-right">
                {catalog.listings} {catalog.syncedAt ? `· ${formatDateTime(catalog.syncedAt)}` : "· leitura não concluída"}
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p className="font-body text-body-sm text-on-surface-variant">
          {configured ? connectHint(channel) : copy.notConfigured}
        </p>
      )}

      {active?.status === "needs_reconnection" ? (
        <p className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-3 font-body text-body-sm text-amber-300" role="status">
          {describeSalesChannelError(active.lastSyncErrorCode ?? "needs_reconnection", channel)}
        </p>
      ) : active && (active.syncStatus === "failed" || active.syncStatus === "partial") && active.lastSyncErrorCode ? (
        <p className="rounded-lg border border-error/30 bg-error-container/10 p-3 font-body text-body-sm text-error" role="status">
          {describeSalesChannelError(active.lastSyncErrorCode, channel)}
        </p>
      ) : null}

      {canManage ? (
        <div className="flex flex-wrap items-center gap-3">
          {!active || active.status === "needs_reconnection" ? (
            <form action={connectAction}>
              <PendingButton busy="Redirecionando…" disabled={!configured} idle={active ? `Reconectar ${copy.name}` : `Conectar ${copy.name}`} />
            </form>
          ) : (
            <form action={syncAction}>
              <input name="channel" type="hidden" value={channel} />
              <PendingButton busy="Sincronizando…" disabled={!configured} idle="Sincronizar agora" variant="outline" />
            </form>
          )}
          {channel !== "mercadolivre" && active?.status === "connected" ? (
            <form action={catalogAction}>
              <PendingButton busy="Lendo anúncios…" disabled={!configured} idle="Ler anúncios" variant="outline" />
            </form>
          ) : null}
          {active ? (
            <ConfirmDialog
              confirmLabel="Desconectar"
              description="A Only Seller apaga o acesso à conta e para de importar pedidos. Os pedidos já importados continuam no histórico."
              onConfirm={() => {
                const formData = new FormData();
                formData.set("channel", channel);
                return disconnectSalesChannelAction(initialSalesChannelActionState, formData);
              }}
              title={`Desconectar ${copy.name}`}
              trigger={
                <span className="w-fit rounded-lg border border-error/30 px-4 py-2 font-label text-label-sm text-error transition-colors hover:bg-error-container/10">
                  Desconectar
                </span>
              }
            />
          ) : null}
        </div>
      ) : (
        <p className="font-body text-body-sm text-on-surface-variant">Sua função pode ver este canal, mas não conectar ou sincronizar.</p>
      )}

      {connectState.status === "error" ? (
        <p className="font-body text-body-sm text-error" role="alert">
          {connectState.message}
        </p>
      ) : null}
      {catalog && active ? (
        <Link className="w-fit font-label text-label-md text-primary underline-offset-4 hover:underline" href={`/painel/canais/anuncios?channel=${channel}`}>
          Ver anúncios e vínculos
        </Link>
      ) : null}
      {catalogState.status !== "idle" ? (
        <p className={`font-body text-body-sm ${catalogState.status === "error" ? "text-error" : "text-emerald-400"}`} role="status">
          {catalogState.message}
        </p>
      ) : null}
      {syncState.status !== "idle" ? (
        <p className={`font-body text-body-sm ${syncState.status === "error" ? "text-error" : "text-emerald-400"}`} role="status">
          {syncState.message}
        </p>
      ) : null}
    </div>
  );
}
