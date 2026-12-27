import "server-only";

import { headers } from "next/headers";

/**
 * Envio nativo do formulário, antes do JavaScript carregar ou sem ele: o
 * cliente do Next marca toda chamada feita pelo navegador com o cabeçalho
 * `Next-Action`; o POST nativo do `<form>` não leva esse cabeçalho.
 *
 * Nas ações da loja, o envio nativo termina em 303 (redirect) em vez de
 * devolver estado: devolver estado obriga o servidor a renderizar a página
 * como resposta do POST, e essa resposta nunca chegava ao navegador
 * (JON-222; o servidor ficava preso renderizando).
 */
export async function isNativeFormSubmission(): Promise<boolean> {
  return !(await headers()).has("next-action");
}
