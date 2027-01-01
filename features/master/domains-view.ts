import { buildExpectedRecords, CERTIFICATE_WINDOW_MS } from "@/features/settings/domain-setup";

/** Uma linha da lista de domínios do master: só o que a tela precisa, nunca o hash do desafio. */
export interface MasterDomainRow {
  id: string;
  tenantId: string;
  storeName: string;
  storeSlug: string;
  domain: string;
  isPrimary: boolean;
  status: "pending" | "verifying" | "active";
  vercelStatus: string | null;
  vercelErrorCode: string | null;
  vercelRegisteredAt: string | null;
  vercelLastCheckedAt: string | null;
  verifiedAt: string | null;
  createdAt: string;
}

export type MasterDomainStateKey = "awaiting_dns" | "verifying_ownership" | "not_connected" | "awaiting_pointing" | "issuing_certificate" | "live" | "error" | "unknown";

export interface MasterDomainState {
  key: MasterDomainStateKey;
  label: string;
  tone: "success" | "critical" | "neutral" | "warning" | "brand";
  /** Motivo curto para quem dá suporte; sem detalhe técnico da Vercel. */
  reason: string;
}

/** Mesmos estados que o lojista vê (features/settings/domain-setup.ts), lidos só do que está salvo: o master não consulta DNS ao abrir a lista. */
export function masterDomainState(row: Pick<MasterDomainRow, "status" | "vercelStatus" | "vercelRegisteredAt">, now: Date): MasterDomainState {
  if (row.status === "pending") return { key: "awaiting_dns", label: "Aguardando DNS", tone: "neutral", reason: "A loja ainda não publicou o registro TXT de posse." };
  if (row.status === "verifying") return { key: "verifying_ownership", label: "Verificando posse", tone: "warning", reason: "O registro TXT ainda não foi encontrado ou está com valor diferente." };
  switch (row.vercelStatus) {
    case "registered": {
      const since = row.vercelRegisteredAt ? now.getTime() - new Date(row.vercelRegisteredAt).getTime() : Number.POSITIVE_INFINITY;
      return since < CERTIFICATE_WINDOW_MS
        ? { key: "issuing_certificate", label: "Emitindo certificado", tone: "warning", reason: "Conectado à Vercel há poucos minutos." }
        : { key: "live", label: "No ar", tone: "success", reason: "Conectado e apontando para a loja." };
    }
    case "registering":
      return { key: "awaiting_pointing", label: "Aguardando apontamento", tone: "warning", reason: "A Vercel aceitou o domínio, mas o DNS ainda não aponta para ela." };
    case "configuration_error":
      return { key: "error", label: "Erro de configuração", tone: "critical", reason: "O DNS aponta para outro lugar ou o domínio está em outro projeto." };
    case "certificate_error":
      return { key: "error", label: "Erro no certificado", tone: "critical", reason: "A Vercel não conseguiu emitir o certificado." };
    case "unknown":
      return { key: "unknown", label: "Sem resposta da Vercel", tone: "neutral", reason: "Não foi possível confirmar o estado na última consulta." };
    default:
      return { key: "not_connected", label: "Não conectado à Vercel", tone: "neutral", reason: "Posse confirmada; a conexão com a Vercel ainda não foi feita." };
  }
}

export const MASTER_DOMAIN_FILTERS = ["awaiting_dns", "verifying_ownership", "not_connected", "awaiting_pointing", "issuing_certificate", "live", "error", "unknown"] as const;

/** "Conectar à Vercel" só faz sentido com a posse confirmada e sem registro na Vercel ainda. */
export function canConnectToVercel(row: Pick<MasterDomainRow, "status" | "vercelStatus" | "vercelRegisteredAt">): boolean {
  return row.status === "active" && !row.vercelRegisteredAt && (row.vercelStatus === null || row.vercelStatus === "not_registered" || row.vercelStatus === "unknown" || row.vercelStatus === "configuration_error");
}

/** Registros que a loja precisa publicar, só com tipo e nome (o valor do TXT aparece uma vez para a loja; A/CNAME vêm da Vercel). */
export function expectedRecordHints(domain: string): { type: "TXT" | "A" | "CNAME"; host: string; note: string }[] {
  const records = buildExpectedRecords({ domain, txt: { fqdn: "", value: "" }, cname: "vercel", ipv4: "vercel" });
  return records.map((record) => ({
    type: record.type,
    host: record.host,
    note: record.key === "txt" ? "prova que o domínio é da loja" : record.required ? "leva o domínio para a loja" : "opcional: endereço alternativo",
  }));
}
