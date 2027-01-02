/**
 * F-1a — aviso da tela de Entrega do lojista sobre a entrega própria por região.
 *
 * - `needs_zone`: a loja JÁ está sob a regra (tabela aplicada e recurso ligado no plano), a entrega própria está ativa e não há
 *   nenhuma zona ativa. O servidor, nesse caso, não oferece a modalidade (fail-closed): o aviso diz o que fazer.
 * - `coming`: a regra ainda não foi aplicada no banco (janela futura) e a loja tem entrega própria ativa. Só informa, sem data e
 *   sem prometer nada além do que já está decidido; nada muda para os clientes até lá.
 * - `none`: nada a avisar (modalidade desligada, plano sem o recurso, ou já há zona ativa).
 */

export type ZonesAlert = "none" | "needs_zone" | "coming";

export interface ZonesAlertInput {
  ownDeliveryActive: boolean;
  tableAvailable: boolean;
  featureEnabled: boolean;
  activeZones: number;
}

export function zonesAlertFor(input: ZonesAlertInput): ZonesAlert {
  if (!input.ownDeliveryActive) return "none";
  if (!input.tableAvailable) return "coming";
  if (!input.featureEnabled) return "none";
  return input.activeZones === 0 ? "needs_zone" : "none";
}

export const ZONES_ALERT_TEXT = {
  needs_zone: {
    title: "Cadastre uma zona para continuar oferecendo entrega própria",
    body: "Sem nenhuma zona ativa, a entrega própria não aparece para os seus clientes. Cadastre ao menos uma área (faixa de CEP ou bairro) com preço e prazo.",
  },
  coming: {
    title: "Entrega própria por região a caminho",
    body: "Em breve você cadastrará aqui as áreas atendidas (faixa de CEP ou bairro), com preço e prazo. Lojas sem nenhuma área cadastrada deixarão de oferecer entrega própria. Até lá, nada muda para os seus clientes.",
  },
} as const;
