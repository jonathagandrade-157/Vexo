/** Fiscal (JON-190): rótulos, validação de CPF/CNPJ e CSV de exportação. */

export const KIND_LABELS: Record<string, string> = { nfce: "NFC-e (balcão)", nfe: "NF-e (venda online)", nfe_return: "NF-e de devolução" };
export const STATUS_LABELS: Record<string, string> = {
  draft: "Rascunho",
  sending: "Enviado, sem resposta",
  authorized: "Autorizado",
  rejected: "Rejeitado",
  cancelled: "Cancelado",
};
export const EVENT_LABELS: Record<string, string> = {
  prepared: "Preparado",
  sent: "Enviado",
  authorized: "Autorizado",
  rejected: "Rejeitado",
  no_response: "Sem resposta",
  queried: "Reconsultado",
  corrected: "Corrigido",
  cancelled: "Cancelado",
  duplicate_detected: "Duplicidade evitada",
};
export const SOURCE_LABELS: Record<string, string> = { pos_sale: "Venda no balcão", site_order: "Pedido do site", after_sales: "Devolução" };
export const ENVIRONMENT_LABELS: Record<string, string> = {
  simulated: "Simulado — sem valor fiscal",
  homologation: "Homologação do emissor",
};

export function onlyDigits(value: string): string {
  return value.replace(/\D/g, "");
}

/** CPF (11) ou CNPJ (14) com dígitos verificadores corretos. */
export function isValidTaxDocument(raw: string): boolean {
  const d = onlyDigits(raw);
  if (!/^(\d{11}|\d{14})$/.test(d) || /^(\d)\1+$/.test(d)) return false;
  const n = [...d].map(Number);
  if (d.length === 11) {
    for (const i of [0, 1]) {
      let s = 0;
      for (let r = 0; r < 9 + i; r++) s += n[r]! * (10 + i - r);
      const dv = ((s * 10) % 11) % 10;
      if (dv !== n[9 + i]) return false;
    }
    return true;
  }
  const weights = [
    [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
    [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
  ];
  for (const i of [0, 1]) {
    const s = weights[i]!.reduce((acc, w, r) => acc + n[r]! * w, 0);
    const dv = s % 11 < 2 ? 0 : 11 - (s % 11);
    if (dv !== n[12 + i]) return false;
  }
  return true;
}

export function maskTaxDocument(digits: string | null): string {
  if (!digits) return "Consumidor não identificado";
  return `${"*".repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}

export function formatAccessKey(key: string): string {
  return key.replace(/(\d{4})(?=\d)/g, "$1 ");
}

/** "2026-12" → primeiro dia do mês, ou null. */
export function parseCompetence(raw: string | undefined | null): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(raw ?? "");
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return `${m[1]}-${m[2]}-01`;
}

export interface ExportRow {
  issued_on: string;
  kind: string;
  model: string;
  series: number;
  number: number;
  access_key: string;
  status: string;
  environment: string;
  protocol: string | null;
  recipient_document: string | null;
  total_cents: number | string;
  source_ref: string;
  related_access_key: string | null;
  cancelled_at: string | null;
}

function csvCell(value: string): string {
  // Neutraliza fórmula em planilha e escapa aspas.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[;"\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function exportCsv(rows: ExportRow[]): string {
  const header = ["data_emissao", "tipo", "modelo", "serie", "numero", "chave", "situacao", "ambiente", "protocolo", "destinatario", "valor", "origem", "chave_referenciada", "cancelado_em"];
  const lines = rows.map((r) =>
    [
      r.issued_on,
      r.kind,
      r.model,
      String(r.series),
      String(r.number),
      r.access_key,
      r.status,
      r.environment,
      r.protocol ?? "",
      r.recipient_document ?? "",
      (Number(r.total_cents) / 100).toFixed(2).replace(".", ","),
      r.source_ref,
      r.related_access_key ?? "",
      r.cancelled_at ?? "",
    ]
      .map(csvCell)
      .join(";"),
  );
  return `\uFEFF${[header.join(";"), ...lines].join("\n")}\n`;
}

export function describeFiscalError(message: string | undefined): string {
  const m = message ?? "";
  if (m.includes("query the provider first")) return "O último envio ficou sem resposta. Reconsulte antes de reenviar.";
  if (m.includes("must be corrected first")) return "Documento rejeitado: corrija antes de reenviar.";
  if (m.includes("only rejected documents can be corrected")) return "Só documentos rejeitados podem ser corrigidos.";
  if (m.includes("original sale has no authorized")) return "A venda original ainda não tem NFC-e autorizada.";
  if (m.includes("fiscal source not found")) return "Venda, pedido pago ou protocolo não encontrado nesta loja.";
  if (m.includes("fiscal source has no items")) return "Não há itens para o documento.";
  if (m.includes("11 or 14 digits")) return "CPF/CNPJ precisa ter 11 ou 14 dígitos.";
  if (m.includes("cancel reason")) return "A justificativa precisa ter de 15 a 255 caracteres.";
  if (m.includes("only authorized documents can be cancelled")) return "Só documentos autorizados podem ser cancelados.";
  if (m.includes("accountant must create")) return "Essa pessoa ainda não tem conta na Only Seller. Peça para criar a conta e tente de novo.";
  if (m.includes("insufficient permission")) return "Você não tem permissão para esta ação.";
  if (m.includes("homologation_gate")) return "Homologação exige decisão fiscal confirmada, emissor real e credencial.";
  if (m.includes("invalid")) return "Dados inválidos. Revise e tente de novo.";
  return "Não foi possível concluir. Tente de novo.";
}
