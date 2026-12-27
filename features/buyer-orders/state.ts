/** Espera entre pedidos de código no mesmo navegador (o servidor confere; a tela só conta o tempo). */
export const BUYER_RESEND_WAIT_SECONDS = 60;

/** Estado do formulário de entrada do "Meus pedidos" (passo do e-mail ou do código). */
export type BuyerAccessState =
  | { step: "email"; email?: string; captcha?: boolean; error?: string }
  | {
      step: "code";
      email: string;
      maskedEmail: string;
      error?: string;
      /** Aviso neutro (código novo pedido, ou espere para pedir outro). */
      notice?: string;
      /** Segundos até poder pedir outro código. */
      resendIn?: number;
    };

export const initialBuyerAccessState: BuyerAccessState = { step: "email" };

/**
 * Mesma frase, mesmo passo e mesma resposta para código errado, vencido,
 * travado ou pedido em outro navegador, e para e-mail com ou sem pedido: a
 * tela nunca revela quem é cliente da loja nem quantas tentativas restam.
 */
export const CODE_REJECTED = "Código incorreto ou vencido. Peça um novo.";
export const NEW_CODE_REQUESTED = "Pedimos um novo código. Se houver pedidos com este e-mail, ele chega em instantes; o anterior deixa de valer.";
export const RESEND_WAIT = "Já pedimos um código para este e-mail há pouco. Use esse código ou aguarde para pedir outro.";
