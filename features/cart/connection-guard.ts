/**
 * JON-222 etapa 9 — mensagens de falha de conexão nas Actions do carrinho
 * (mostradas por components/storefront/action-error-boundary.tsx).
 * Adicionar soma unidades: se a resposta se perdeu depois de gravar, tocar
 * de novo somaria outra, por isso a mensagem manda conferir o carrinho.
 * Quantidade e remoção enviam o valor final, então repetir é seguro.
 */
export const ADD_CONNECTION_ERROR = "Não recebemos a resposta da loja. Confira o carrinho antes de tocar de novo.";
export const UPDATE_CONNECTION_ERROR = "Não recebemos a resposta da loja. Toque de novo para tentar.";
