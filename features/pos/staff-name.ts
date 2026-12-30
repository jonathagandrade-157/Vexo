/**
 * JON-267 — nome da equipe em papel que vai para o cliente (comprovante do
 * balcão, orçamento). O PDV guarda o nome do operador na hora da venda e, sem
 * nome no perfil, o que fica guardado é o e-mail (`private.pos_current_user_name`).
 * Um comprovante entregue ao cliente nunca mostra e-mail da equipe.
 *
 * Regra: sem nome, ou com um valor que parece e-mail (tem "@"), mostra
 * "equipe da loja"; com nome, só o primeiro nome. Aplica-se na leitura, então
 * cobre também as vendas antigas, que já foram gravadas com o e-mail. Dentro do
 * painel, para a equipe, o nome completo (ou e-mail) continua onde já aparece.
 */
export const STAFF_NAME_FALLBACK = "equipe da loja";

export function customerFacingStaffName(raw: string | null | undefined): string {
  const name = (raw ?? "").trim();
  if (!name || name.includes("@")) return STAFF_NAME_FALLBACK;
  const first = name.split(/\s+/)[0]!;
  return first.includes("@") ? STAFF_NAME_FALLBACK : first;
}
