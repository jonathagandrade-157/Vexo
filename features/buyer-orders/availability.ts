/**
 * JON-222 "Meus pedidos": só existe com o envio de e-mail configurado
 * (RESEND_API_KEY e EMAIL_FROM). Sem eles, nada aparece: o link some do
 * rodapé, do menu e da tela de link vencido, a rota responde 404 e o botão
 * do painel some. Nunca cai no remetente de teste do Resend.
 */
export function isBuyerOrdersEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.RESEND_API_KEY?.trim() && env.EMAIL_FROM?.trim());
}
