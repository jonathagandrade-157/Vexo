/**
 * JON-222 "Meus pedidos": e-mail com o código de 6 dígitos. Template puro
 * (sem I/O). Não repete o e-mail do comprador nem lista pedidos: quem abrir
 * a caixa de entrada de outra pessoa não aprende nada além do nome da loja.
 */
export interface BuyerLoginCodeEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function buildBuyerLoginCodeEmail(input: { storeName: string; code: string; minutes: number }): BuyerLoginCodeEmail {
  if (!/^\d{6}$/.test(input.code)) throw new Error("login code must be 6 digits");
  const store = escapeHtml(input.storeName);
  const subject = `Seu código para ver os pedidos em ${input.storeName}`;
  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;padding:24px;background:#f6f6f6;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:24px">
<p style="margin:0 0 12px;font-size:16px">Use este código para ver seus pedidos em <strong>${store}</strong>:</p>
<p style="margin:0 0 16px;font-size:32px;letter-spacing:8px;font-weight:bold;font-family:'Courier New',monospace">${input.code}</p>
<p style="margin:0 0 8px;font-size:14px;color:#555555">Ele vale por ${input.minutes} minutos e só funciona no navegador em que você pediu.</p>
<p style="margin:0;font-size:14px;color:#555555">Se não foi você, ignore este e-mail. Ninguém consegue entrar sem este código.</p>
</div></body></html>`;
  const text = `Use este código para ver seus pedidos em ${input.storeName}: ${input.code}\n\nEle vale por ${input.minutes} minutos e só funciona no navegador em que você pediu.\nSe não foi você, ignore este e-mail.`;
  return { subject, html, text };
}
