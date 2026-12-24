import { normalizeBrazilianPhone } from "@/lib/whatsapp/phone";

/**
 * Clientes, orçamentos, comissões, filiais e retiradas (JON-194). Funções
 * puras: o banco valida de novo e decide permissão e filial.
 */

export const QUOTE_STATUS_LABELS: Record<string, string> = { open: "Aberto", converted: "Convertido em venda", cancelled: "Cancelado" };
export const PICKUP_STATUS_LABELS: Record<string, string> = {
  awaiting_transfer: "Aguardando transferência",
  ready: "Pronto para retirar",
  picked_up: "Retirado",
};
export const HISTORY_KIND_LABELS: Record<string, string> = { site_order: "Pedido do site", pos_sale: "Venda no balcão", quote: "Orçamento" };
export const ROLE_LABELS: Record<string, string> = { OWNER: "Dono", ADMIN: "Administrador", MANAGER: "Gerente", OPERATOR: "Operador", SUPPORT: "Suporte" };

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** Telefone brasileiro em E.164 (+55…); vazio = sem telefone; inválido = undefined. */
export function normalizeCustomerPhone(raw: string | null | undefined): string | null | undefined {
  const text = (raw ?? "").trim();
  if (text === "") return null;
  const normalized = normalizeBrazilianPhone(text);
  return normalized ? `+${normalized}` : undefined;
}

/** CPF (11) ou CNPJ (14) só com dígitos; vazio = sem documento; inválido = undefined. */
export function normalizeDocument(raw: string | null | undefined): string | null | undefined {
  const digits = (raw ?? "").replace(/\D/g, "");
  if (digits === "") return null;
  if (digits.length === 11 && validCpf(digits)) return digits;
  if (digits.length === 14 && validCnpj(digits)) return digits;
  return undefined;
}

function validCpf(d: string): boolean {
  if (/^(\d)\1{10}$/.test(d)) return false;
  const check = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return (r === 10 ? 0 : r) === Number(d[len]);
  };
  return check(9) && check(10);
}

function validCnpj(d: string): boolean {
  if (/^(\d)\1{13}$/.test(d)) return false;
  const check = (len: number) => {
    const weights = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((acc, w, i) => acc + Number(d[i]) * w, 0);
    const r = sum % 11;
    return (r < 2 ? 0 : 11 - r) === Number(d[len]);
  };
  return check(12) && check(13);
}

export function formatDocument(doc: string | null | undefined): string {
  if (!doc) return "";
  if (doc.length === 11) return `${doc.slice(0, 3)}.${doc.slice(3, 6)}.${doc.slice(6, 9)}-${doc.slice(9)}`;
  if (doc.length === 14) return `${doc.slice(0, 2)}.${doc.slice(2, 5)}.${doc.slice(5, 8)}/${doc.slice(8, 12)}-${doc.slice(12)}`;
  return doc;
}

export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const m = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(phone);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : phone;
}

export function normalizeEmail(raw: string | null | undefined): string | null | undefined {
  const text = (raw ?? "").trim().toLowerCase();
  if (text === "") return null;
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text) && text.length <= 254 ? text : undefined;
}

/** "10" ou "7,5" → pontos-base (0 a 50%). */
export function parseCommissionPercent(raw: string): number | null {
  const text = raw.trim().replace(",", ".");
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(text)) return null;
  const bps = Math.round(Number(text) * 100);
  return bps >= 0 && bps <= 5000 ? bps : null;
}

export function formatPercentBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return "—";
  return `${(bps / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;
}

export function pickupCodeValid(code: string): boolean {
  return /^\d{6}$/.test(code.trim());
}

export function describeSalesTeamError(message: string | undefined): string {
  const text = message ?? "";
  const rules: Array<[string, string]> = [
    ["insufficient permission", "Você não tem permissão para esta ação."],
    ["no access to this branch", "Você não atua nesta filial."],
    ["no access to the pickup branch", "Só quem atua na filial de retirada entrega o pedido."],
    ["no access to the origin branch", "Só quem atua na filial de origem envia a transferência."],
    ["store is not active", "A loja não está ativa."],
    ["a customer with this e-mail or phone already exists", "Já existe um cliente com este e-mail ou telefone."],
    ["invalid customer", "Revise os dados do cliente (nome, e-mail, telefone com DDD e CPF/CNPJ)."],
    ["customer not found", "Cliente não encontrado nesta loja."],
    ["salesperson is not a member", "O vendedor escolhido não vende nesta loja."],
    ["quote prices changed", "Os preços mudaram desde o orçamento. Faça um novo orçamento para o cliente conferir."],
    ["quote expired", "O orçamento venceu. Faça um novo."],
    ["quote is cancelled", "Este orçamento foi cancelado."],
    ["quote already converted", "Este orçamento já virou venda."],
    ["quote not found", "Orçamento não encontrado."],
    ["invalid quote", "Revise os itens e a validade do orçamento (1 a 90 dias)."],
    ["requires selecting a variant", "Escolha a variação do produto."],
    ["no longer available", "Um dos produtos não está mais disponível."],
    ["product is not available", "Um dos produtos não está mais disponível."],
    ["insufficient stock", "Estoque insuficiente para um dos itens."],
    ["cash session is closed", "Este caixa está fechado."],
    ["cash session not found", "Caixa não encontrado."],
    ["received amount is less", "O valor recebido é menor que o total."],
    ["this register is already open", "Este caixa já está aberto."],
    ["register not found", "Caixa não encontrado nesta loja."],
    ["close the register before deactivating", "Feche o caixa antes de desativá-lo."],
    ["a register with this name already exists", "Já existe um caixa com este nome nesta filial."],
    ["a branch with this name already exists", "Já existe uma filial com este nome."],
    ["the main branch cannot be deactivated", "A filial principal não pode ser desativada."],
    ["branch not found", "Filial não encontrada."],
    ["pickup branch not found", "Filial de retirada não encontrada."],
    ["member not found", "Membro não encontrado nesta loja."],
    ["invalid commission rate", "A comissão deve ficar entre 0% e 50%."],
    ["pickup is waiting for the transfer", "A mercadoria ainda não chegou na filial de retirada."],
    ["wrong pickup code", "Código de retirada incorreto."],
    ["tell who picked up", "Informe quem retirou."],
    ["not enough physical stock to transfer", "Não há peças suficientes para transferir."],
    ["pickup not found", "Retirada não encontrada."],
    ["invalid period", "Período inválido (até 366 dias)."],
  ];
  for (const [needle, friendly] of rules) if (text.includes(needle)) return friendly;
  return "Não foi possível concluir a operação. Tente novamente.";
}

export function validPeriod(from: string | undefined, to: string | undefined, today: string): { from: string; to: string } {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const end = to && iso.test(to) ? to : today;
  const defaultStart = `${today.slice(0, 8)}01`;
  const start = from && iso.test(from) ? from : defaultStart;
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
  if (!(days >= 0 && days <= 366)) return { from: defaultStart, to: today };
  return { from: start, to: end };
}
