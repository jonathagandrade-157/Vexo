/** Estado do formulário de entrada do "Meus pedidos" (passo do e-mail ou do código). */
export type BuyerAccessState =
  | { step: "email"; email?: string; captcha?: boolean; error?: string }
  | { step: "code"; email: string; maskedEmail: string; error?: string };

export const initialBuyerAccessState: BuyerAccessState = { step: "email" };

/** A mesma resposta para código errado, vencido, bloqueado ou de outro navegador. */
export const CODE_REJECTED = "Código incorreto ou vencido. Peça um novo.";
