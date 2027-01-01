/**
 * F-marca — o comprador recebe e-mail COM O NOME DA LOJA no remetente, nunca com o da Only Seller.
 * Só o nome de exibição muda: o endereço continua sendo o domínio verificado da plataforma (`EMAIL_FROM`),
 * porque é o único que o provedor autoriza a enviar.
 */

/** Tira o que quebra o cabeçalho (aspas, colchetes, quebra de linha, < >) e limita o tamanho. */
export function safeDisplayName(name: string): string {
  return name.replace(/[\r\n"<>\\@]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 64);
}

/** Extrai só o endereço de `Nome <a@b.c>`, `"Nome" <a@b.c>` ou `a@b.c`. */
export function senderAddress(emailFrom: string): string {
  const match = /<([^<>]+)>\s*$/.exec(emailFrom.trim());
  return (match ? match[1]! : emailFrom).trim();
}

/** `"Nome da loja" <endereço>`; loja sem nome utilizável usa o `EMAIL_FROM` como veio. */
export function storeSender(emailFrom: string, storeName: string): string {
  const display = safeDisplayName(storeName);
  if (!display) return emailFrom;
  return `"${display}" <${senderAddress(emailFrom)}>`;
}
