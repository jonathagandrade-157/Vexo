import type { SalesChannel } from "@/lib/sales-channels/types";

/**
 * JON-262 — o que a tela de canais promete, por estado, sem prometer nada que o código não faça.
 *
 * Fatos (conferidos no código):
 *  - Conectar lê pedidos (os três canais) e anúncios (Shopee e TikTok Shop).
 *  - O envio de saldo aos anúncios vinculados (`lib/sales-channels/stock-publish.ts`) só acontece com a chave
 *    global `SALES_CHANNEL_STOCK_PUBLISH=enabled` NO SERVIDOR e com a opção `stock_publish_enabled` ligada
 *    na conexão. Por padrão está desligado.
 * Função pura: o texto de cada estado fica num lugar só e é testado.
 */

/** Cabeçalho da tela de canais. */
export const CHANNELS_INTRO =
  "Conecte suas contas de marketplace e acompanhe os pedidos em um só lugar. Ao conectar, o Only Seller lê pedidos e anúncios. O envio do saldo do Only Seller para os anúncios vinculados fica desligado até você ligar, canal por canal.";

const NAMES: Record<SalesChannel, string> = {
  mercadolivre: "do Mercado Livre",
  shopee: "da Shopee",
  tiktokshop: "do TikTok Shop",
};

/** Texto do cartão de um canal ainda não conectado: o que a conexão lê e o que o lojista precisa fazer. */
export function connectHint(channel: SalesChannel): string {
  const reads = channel === "mercadolivre" ? "seus pedidos" : "pedidos e anúncios";
  const authorization =
    channel === "mercadolivre"
      ? "Conecte a conta de vendedor pela autorização oficial do Mercado Livre."
      : channel === "shopee"
        ? "Conecte a loja pela autorização oficial da Shopee Open Platform (Shopee Brasil)."
        : "Conecte a loja pela autorização oficial do TikTok Shop (loja local do Brasil).";
  const steps =
    channel === "mercadolivre"
      ? "Depois de conectar, sincronize para importar os pedidos."
      : "Depois de conectar, sincronize os pedidos, leia os anúncios e vincule cada anúncio a um produto.";
  return `${authorization} A conexão lê ${reads}. ${steps} O saldo do Only Seller só é enviado ${NAMES[channel]} se você ligar o envio de saldo depois (começa desligado).`;
}

export type StockSendStateKey = "off" | "on" | "on_unavailable" | "unavailable";

export interface StockSendState {
  key: StockSendStateKey;
  /** Frase do estado, para o cartão do canal. */
  text: string;
}

/**
 * Estado real do envio de saldo de UMA conexão.
 * @param optionEnabled a opção da conexão (`stock_publish_enabled`)
 * @param available a chave global do servidor (`isStockPublishEnabled()`)
 */
export function stockSendState({ optionEnabled, available }: { optionEnabled: boolean; available: boolean }): StockSendState {
  if (optionEnabled && available) {
    return { key: "on", text: "Envio de saldo ligado: o Only Seller atualiza a quantidade dos anúncios vinculados." };
  }
  if (optionEnabled) {
    return {
      key: "on_unavailable",
      text: "Envio de saldo ligado na conexão, mas ainda não liberado neste ambiente: por enquanto o saldo do Only Seller não é enviado.",
    };
  }
  if (!available) {
    return { key: "unavailable", text: "Envio de saldo indisponível neste ambiente: o saldo do Only Seller não é enviado." };
  }
  return { key: "off", text: "Envio de saldo desligado: o saldo do Only Seller não é enviado. Para ligar, use a opção de envio mais abaixo nesta página." };
}
