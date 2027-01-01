/**
 * Parte H — domínio próprio em linguagem de lojista. Só funções puras: o que o lojista precisa copiar, como cada registro
 * está no DNS e em que fase está o domínio. Nada aqui toca banco, rede ou DNS (as Server Actions consultam e entregam o
 * resultado já pronto). Os valores de apontamento (CNAME e IPv4) sempre vêm da API da Vercel, nunca fixos no código.
 */

export type DnsRecordType = "TXT" | "CNAME" | "A";
export type RecordKey = "txt" | "main" | "alt";

export interface ExpectedRecord {
  key: RecordKey;
  type: DnsRecordType;
  /** Como se digita no painel do provedor: "@" para a raiz, "www", "_vexo-challenge", "_vexo-challenge.loja". */
  host: string;
  /** Nome completo consultado no DNS. */
  fqdn: string;
  value: string;
  /** `false` só no endereço alternativo (www ou raiz), que é uma escolha do lojista. */
  required: boolean;
  label: string;
}

export type RecordCheck = "found" | "waiting" | "different" | "unknown";

export interface RecordState extends ExpectedRecord {
  check: RecordCheck;
  /** O que o DNS devolveu (até 3 valores), para mostrar "valor diferente: …". */
  found: string[];
}

/** Sufixos de duas partes usados no Brasil: o domínio registrável tem três rótulos (minhaloja.com.br). */
const SECOND_LEVEL_SUFFIXES = new Set([
  "com.br", "net.br", "org.br", "edu.br", "gov.br", "ind.br", "art.br", "eco.br", "emp.br", "eti.br", "far.br", "fot.br",
  "inf.br", "jor.br", "mus.br", "tur.br", "tv.br", "adv.br", "app.br", "dev.br", "log.br", "loj.br", "ong.br", "psc.br",
  "co.uk", "org.uk", "com.ar", "com.pt", "com.mx", "com.co", "co.nz", "com.au",
]);

export function splitZone(domain: string): { zone: string; sub: string | null } {
  const labels = domain.trim().toLowerCase().replace(/\.$/, "").split(".");
  const suffixLength = SECOND_LEVEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 2 : 1;
  const zoneLength = Math.min(labels.length, suffixLength + 1);
  const zone = labels.slice(-zoneLength).join(".");
  const sub = labels.length > zoneLength ? labels.slice(0, labels.length - zoneLength).join(".") : null;
  return { zone, sub };
}

export function isApexDomain(domain: string): boolean {
  return splitZone(domain).sub === null;
}

/** O outro endereço que o lojista pode querer: a raiz oferece o `www` e o `www` oferece a raiz. Outros subdomínios não têm par. */
export function alternateDomain(domain: string): string | null {
  const { zone, sub } = splitZone(domain);
  if (sub === null) return `www.${zone}`;
  if (sub === "www") return zone;
  return null;
}

function hostLabel(domain: string): string {
  return splitZone(domain).sub ?? "@";
}

export interface ExpectedRecordsInput {
  domain: string;
  /** Registro de posse gerado pela Only Seller; `null` quando o valor não está mais em memória (recarregou a página). */
  txt: { fqdn: string; value: string } | null;
  /** Apontamento recomendado pela Vercel; `null` no ambiente sem credencial da Vercel. */
  cname: string | null;
  ipv4: string | null;
}

export function buildExpectedRecords({ domain, txt, cname, ipv4 }: ExpectedRecordsInput): ExpectedRecord[] {
  const records: ExpectedRecord[] = [];
  const { sub } = splitZone(domain);

  if (txt) {
    records.push({
      key: "txt",
      type: "TXT",
      host: sub ? `_vexo-challenge.${sub}` : "_vexo-challenge",
      fqdn: txt.fqdn,
      value: txt.value,
      required: true,
      label: "Prova que o domínio é seu",
    });
  }

  if (sub === null) {
    if (ipv4) records.push({ key: "main", type: "A", host: "@", fqdn: domain, value: ipv4, required: true, label: "Leva o domínio para a sua loja" });
  } else if (cname) {
    records.push({ key: "main", type: "CNAME", host: hostLabel(domain), fqdn: domain, value: cname, required: true, label: "Leva o domínio para a sua loja" });
  }

  const alt = alternateDomain(domain);
  if (alt) {
    const altSub = splitZone(alt).sub;
    if (altSub === null && ipv4) records.push({ key: "alt", type: "A", host: "@", fqdn: alt, value: ipv4, required: false, label: `Opcional: ${alt} também leva para a loja` });
    if (altSub !== null && cname) records.push({ key: "alt", type: "CNAME", host: altSub, fqdn: alt, value: cname, required: false, label: `Opcional: ${alt} também leva para a loja` });
  }

  return records;
}

export function normalizeDnsValue(value: string): string {
  return value.trim().replace(/^"|"$/g, "").replace(/\.$/, "").toLowerCase();
}

export type DnsLookupOutcome = { outcome: "ok"; values: string[] } | { outcome: "empty" } | { outcome: "error" };

/** ✓ encontrado · ⏳ aguardando · ✕ valor diferente (mostrando o que o DNS devolveu) · "unknown" quando a consulta falhou. */
export function evaluateRecord(expected: ExpectedRecord, lookup: DnsLookupOutcome): RecordState {
  if (lookup.outcome === "error") return { ...expected, check: "unknown", found: [] };
  if (lookup.outcome === "empty" || lookup.values.length === 0) return { ...expected, check: "waiting", found: [] };
  const found = lookup.values.slice(0, 3);
  const wanted = normalizeDnsValue(expected.value);
  return { ...expected, check: lookup.values.some((v) => normalizeDnsValue(v) === wanted) ? "found" : "different", found };
}

/**
 * Quando a própria Vercel diz que o apontamento está certo (`misconfigured: false`), ele está certo mesmo que o registro
 * tenha outra forma (CNAME achatado na raiz, por exemplo, devolve vários IPs). Nesse caso os registros de apontamento contam
 * como encontrados.
 */
export function applyVercelVerdict(records: RecordState[], vercelSaysConfigured: boolean | null): RecordState[] {
  if (vercelSaysConfigured !== true) return records;
  return records.map((r) => (r.key === "txt" || r.check === "found" ? r : { ...r, check: "found" as const }));
}

export const RECORD_CHECK_LABELS: Record<RecordCheck, string> = {
  found: "Encontrado",
  waiting: "Aguardando",
  different: "Valor diferente",
  unknown: "Não deu para consultar",
};

export type DomainPhase = "awaiting_dns" | "verifying" | "issuing_certificate" | "live" | "error" | "manual";

export const CERTIFICATE_WINDOW_MS = 10 * 60 * 1000;

export interface PhaseInput {
  status: "pending" | "verifying" | "active";
  vercelStatus: "not_registered" | "registering" | "registered" | "configuration_error" | "certificate_error" | "unknown";
  /** `false` no ambiente sem credencial (ou com credencial recusada): a conexão automática ainda não existe. */
  vercelConfigured: boolean;
  challengeExpired: boolean;
  txt: RecordCheck | null;
  main: RecordCheck | null;
  registeredAt: string | null;
  now: Date;
}

export interface PhaseView {
  phase: DomainPhase;
  title: string;
  detail: string;
  /** O que o lojista faz agora, quando há algo a fazer. */
  action: "none" | "regenerate" | "fix_records";
}

export function resolveDomainPhase(input: PhaseInput): PhaseView {
  if (input.challengeExpired) {
    return { phase: "error", title: "Os registros expiraram", detail: "Passaram mais de 72 horas sem a confirmação. Gere registros novos e copie de novo no seu provedor.", action: "regenerate" };
  }
  if (input.status !== "active") {
    if (input.txt === "different") {
      return { phase: "awaiting_dns", title: "Aguardando o DNS", detail: "Um registro está com valor diferente do esperado. Corrija no seu provedor e verificamos de novo.", action: "fix_records" };
    }
    return { phase: "awaiting_dns", title: "Aguardando o DNS", detail: "Copie os registros abaixo no seu provedor. Conferimos sozinhos, e a propagação pode levar até 24 horas.", action: "none" };
  }
  if (!input.vercelConfigured) {
    return { phase: "manual", title: "Domínio confirmado e salvo", detail: "A conexão automática está sendo configurada pela equipe; seu domínio fica salvo.", action: "none" };
  }
  if (input.vercelStatus === "certificate_error") {
    return { phase: "error", title: "Problema no certificado de segurança", detail: "Não conseguimos emitir o certificado agora. Confira os registros e tente de novo em alguns minutos.", action: "fix_records" };
  }
  if (input.vercelStatus === "configuration_error") {
    const different = input.main === "different";
    return {
      phase: "error",
      title: different ? "O apontamento está com valor diferente" : "O apontamento precisa de ajuste",
      detail: different ? "O DNS aponta para outro lugar. Troque o registro pelo valor indicado abaixo." : "O DNS ainda não aponta para a sua loja. Confira o registro abaixo no seu provedor.",
      action: "fix_records",
    };
  }
  if (input.vercelStatus === "registered") {
    const since = input.registeredAt ? input.now.getTime() - new Date(input.registeredAt).getTime() : Number.POSITIVE_INFINITY;
    if (since < CERTIFICATE_WINDOW_MS) {
      return { phase: "issuing_certificate", title: "Emitindo o certificado de segurança", detail: "O endereço já aponta para a loja. O cadeado (HTTPS) costuma ficar pronto em poucos minutos.", action: "none" };
    }
    return { phase: "live", title: "No ar", detail: "Seu domínio está funcionando.", action: "none" };
  }
  return { phase: "verifying", title: "Verificando o apontamento", detail: "Confirmamos que o domínio é seu. Falta o endereço apontar para a loja; conferimos sozinhos.", action: "none" };
}

/** O último estado guardado só vale para redirecionar visitantes por tantos dias: depois disso a loja volta a responder só no endereço da Only Seller. */
export const REDIRECT_STATUS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface LiveDomainRow {
  vercel_domain_status: string;
  vercel_registered_at: string | null;
  vercel_last_checked_at: string | null;
}

/**
 * Quando é seguro levar quem abriu o endereço da Only Seller para o domínio próprio: ligado à Vercel, com o certificado já
 * emitido (fora da janela de emissão) e com o estado conferido recentemente. Na dúvida não redireciona, e a loja segue no
 * endereço de sempre, nunca numa página que não abre.
 */
export function isLiveForRedirect(row: LiveDomainRow, now: Date): boolean {
  if (row.vercel_domain_status !== "registered" || !row.vercel_registered_at || !row.vercel_last_checked_at) return false;
  if (now.getTime() - new Date(row.vercel_registered_at).getTime() < CERTIFICATE_WINDOW_MS) return false;
  return now.getTime() - new Date(row.vercel_last_checked_at).getTime() <= REDIRECT_STATUS_MAX_AGE_MS;
}

/** Só acompanha sozinho enquanto falta algo acontecer. */
export function isWaitingPhase(phase: DomainPhase): boolean {
  return phase === "awaiting_dns" || phase === "verifying" || phase === "issuing_certificate";
}

/** 30 s no começo, crescendo até 60 s; soma 10 minutos. Depois disso só com "Verificar agora". */
export const POLL_DELAYS_SECONDS = [30, 30, 30, 45, 45, 60, 60, 60, 60, 60, 60, 60] as const;

export function pollDelayMs(attempt: number, scale = 1): number | null {
  const seconds = POLL_DELAYS_SECONDS[attempt];
  return seconds === undefined ? null : Math.max(1, Math.round(seconds * 1000 * scale));
}

export interface ProviderGuide {
  id: string;
  label: string;
  steps: string[];
  note?: string;
}

/** Só texto, sem imagem de terceiros. Os menus mudam de tempos em tempos: cada guia diz o que procurar, não o pixel. */
export const PROVIDER_GUIDES: ProviderGuide[] = [
  {
    id: "registro-br",
    label: "Registro.br",
    steps: [
      "Entre em registro.br com o seu login e abra o domínio na lista.",
      "Procure por DNS e clique em Editar zona (se o domínio usa os servidores do Registro.br) ou em Modo avançado.",
      "Clique em Nova entrada, escolha o tipo (TXT, A ou CNAME) e preencha o nome e o valor da tabela.",
      "Salve e publique as alterações.",
    ],
    note: "Se os servidores DNS do domínio forem de outra empresa (Cloudflare, Hostinger…), edite o DNS lá e não no Registro.br.",
  },
  {
    id: "hostinger",
    label: "Hostinger",
    steps: [
      "Entre na Hostinger, abra Domínios e clique em Gerenciar no seu domínio.",
      "Abra DNS / Servidores de nomes e depois Registros DNS.",
      "Em Adicionar registro, escolha o tipo e preencha Nome e Conteúdo com a tabela.",
      "Se já existir um registro A ou CNAME para o mesmo nome, edite ou apague o antigo.",
    ],
  },
  {
    id: "godaddy",
    label: "GoDaddy",
    steps: [
      "Entre na GoDaddy, abra Meus Produtos e clique em DNS ao lado do domínio.",
      "Clique em Adicionar novo registro.",
      "Escolha o tipo, coloque o Nome e o Valor da tabela e deixe o TTL no padrão.",
      "Salve. Um registro antigo para o mesmo nome precisa ser editado, não duplicado.",
    ],
  },
  {
    id: "locaweb",
    label: "Locaweb",
    steps: [
      "Entre no painel da Locaweb e abra Domínios.",
      "Escolha o domínio e clique em Gerenciar DNS (editar zona DNS).",
      "Adicione um registro novo com o tipo, o nome e o valor da tabela.",
      "Salve e aguarde a propagação.",
    ],
  },
  {
    id: "cloudflare",
    label: "Cloudflare",
    steps: [
      "Entre na Cloudflare, escolha o domínio e abra DNS, depois Registros.",
      "Clique em Adicionar registro e escolha o tipo.",
      "Preencha Nome e Conteúdo com a tabela.",
      "Deixe a nuvem cinza (somente DNS) nos registros A e CNAME e salve.",
    ],
    note: "Deixe a nuvem cinza (somente DNS). Com a nuvem laranja ligada, a verificação e o certificado podem falhar.",
  },
  {
    id: "outro",
    label: "Outro",
    steps: [
      "Abra o painel do lugar onde o domínio foi comprado e procure por DNS, Zona DNS ou Gerenciar DNS.",
      "Adicione um registro novo para cada linha da tabela, com o mesmo tipo, nome e valor.",
      "Se o painel já completa o final do domínio sozinho, digite só o nome curto (por exemplo www ou _vexo-challenge).",
      "Salve e volte aqui: conferimos sozinhos.",
    ],
    note: "Em alguns painéis a raiz do domínio aparece como @ e em outros como campo vazio.",
  },
];
