import { unstable_rethrow } from "next/navigation";

/**
 * JON-222 — a resposta do checkout pode se perder depois de o servidor já
 * ter gravado o pedido (rede móvel, aba suspensa, proxy). Sem este
 * tratamento, a falha da chamada derrubava a página inteira na tela
 * genérica de erro e o comprador perdia o formulário sem saber se comprou.
 *
 * O reenvio é seguro: as duas Actions consultam primeiro
 * `carts.checkout_order_id` e, se o carrinho já virou pedido, só
 * redirecionam para ele — nunca criam outro pedido nem baixam estoque de
 * novo.
 */
export const CHECKOUT_CONNECTION_LOST_MESSAGE =
  "Não recebemos a resposta da loja. Seus dados continuam aqui: toque no botão de novo. Se o pedido já tiver sido criado, você vai direto para ele, sem pedido nem baixa de estoque em dobro.";

interface ActionState {
  status: "idle" | "error" | "success";
  message?: string;
}

/**
 * Envolve a Server Action só no navegador hidratado. Redirecionamento e
 * demais sinais internos do Next continuam propagando (`unstable_rethrow`);
 * qualquer outra falha da chamada vira um erro em linha, com o formulário
 * preservado.
 */
export function withConnectionRecovery<S extends ActionState>(
  action: (previous: S, formData: FormData) => Promise<S>,
): (previous: S, formData: FormData) => Promise<S> {
  return async (previous, formData) => {
    try {
      return await action(previous, formData);
    } catch (error) {
      unstable_rethrow(error);
      return { status: "error", message: CHECKOUT_CONNECTION_LOST_MESSAGE } as S;
    }
  };
}
