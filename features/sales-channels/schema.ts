import { z } from "zod";

import { SALES_CHANNELS, VEXO_ORDER_STATUSES } from "@/lib/sales-channels/types";

/** Definido aqui (não em actions.ts) — arquivos "use server" só exportam funções. */
export interface SalesChannelActionState {
  status: "idle" | "error" | "success";
  message?: string;
}

export const initialSalesChannelActionState: SalesChannelActionState = { status: "idle" };

export const salesChannelSchema = z.enum(SALES_CHANNELS);

export const CHANNEL_LABELS: Record<(typeof SALES_CHANNELS)[number], string> = {
  mercadolivre: "Mercado Livre",
  shopee: "Shopee",
  tiktokshop: "TikTok Shop",
};

export const VEXO_STATUS_LABELS: Record<(typeof VEXO_ORDER_STATUSES)[number], string> = {
  PENDING: "Pendente",
  PAID: "Pago",
  PREPARING: "Em preparação",
  SHIPPED: "Enviado",
  DELIVERED: "Entregue",
  CANCELLED: "Cancelado",
};

/** Mensagens para os códigos de erro de conexão e de sincronização (nunca o texto bruto do marketplace). `{canal}` vira o nome do canal. */
export const SALES_CHANNEL_ERROR_MESSAGES: Record<string, string> = {
  oauth_denied: "A autorização foi cancelada no {canal}.",
  invalid_state: "O link de autorização expirou ou não foi iniciado neste navegador. Tente conectar de novo.",
  session_mismatch: "A sessão mudou durante a autorização. Entre com a conta da loja e tente de novo.",
  not_configured: "A integração ainda não foi configurada pela Only Seller neste ambiente.",
  exchange_failed: "Não foi possível concluir a autorização com o {canal}. Tente de novo.",
  operator_user: "Entre no {canal} com o usuário administrador da conta, não com um colaborador.",
  unsupported_site: "Só contas do Mercado Livre Brasil (MLB) podem ser conectadas.",
  account_in_use: "Esta conta do {canal} já está conectada a outra loja na Only Seller.",
  save_failed: "Não foi possível salvar a conexão. Tente de novo.",
  invalid_grant: "A autorização foi revogada ou expirou no {canal}. Reconecte a conta.",
  needs_reconnection: "A autorização precisa ser renovada. Reconecte a conta.",
  missing_refresh_token: "A autorização precisa ser renovada. Reconecte a conta.",
  rate_limited: "O {canal} limitou temporariamente as consultas. A próxima sincronização tenta de novo.",
  server_error: "O {canal} ficou indisponível durante a sincronização. Ela será retomada.",
  timeout: "O {canal} demorou para responder. A sincronização será retomada.",
  network_error: "Falha de rede ao falar com o {canal}. A sincronização será retomada.",
  forbidden: "O aplicativo não tem permissão de leitura de vendas nesta conta.",
  unauthorized: "O token foi recusado pelo {canal}. A próxima sincronização tenta renovar.",
  invalid_response: "O {canal} devolveu uma resposta inesperada. A sincronização será retomada.",
  time_budget_exceeded: "A sincronização foi pausada por tempo e continua na próxima execução.",
  stale_heartbeat: "A sincronização anterior parou no meio e será retomada.",
  refresh_in_progress: "A renovação do acesso está em andamento. Tente de novo em instantes.",
  already_running: "Já existe uma sincronização em andamento para esta conta.",
  reconnected: "A conta foi reconectada.",
  unsupported_region: "Só lojas do {canal} Brasil podem ser conectadas.",
  multiple_shops: "Autorize uma única loja por vez (a Only Seller liga uma loja do {canal} a cada loja Only Seller).",
  unsupported_account: "Autorize com a conta de vendedor da loja no {canal}.",
  missing_scopes: "A autorização não incluiu a leitura de pedidos e produtos. Autorize de novo aceitando todas as permissões.",
  authorization_cancelled: "A loja retirou a autorização da Only Seller no {canal}. Reconecte para voltar a importar pedidos.",
  invalid_client: "Credenciais do aplicativo Only Seller recusadas pelo {canal}. Avise o suporte.",
  app_blocked: "O aplicativo Only Seller está bloqueado no {canal}. Avise o suporte.",
};

export function describeSalesChannelError(code: string | null | undefined, channel: (typeof SALES_CHANNELS)[number] = "mercadolivre"): string {
  if (!code) return "";
  const message = SALES_CHANNEL_ERROR_MESSAGES[code] ?? "A última sincronização falhou. Ela será tentada de novo.";
  return message.replaceAll("{canal}", CHANNEL_LABELS[channel]);
}
