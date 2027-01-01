import { resolve4, resolveCname, resolveTxt } from "node:dns/promises";

/**
 * Consulta de registros DNS (TXT, A, CNAME) feita sempre no servidor, com timeout curto, sem nunca lançar: todo erro vira um
 * resultado categorizado. `node:dns/promises`, sem dependência nova, como `dns-verification.ts` sempre fez.
 *
 * Suíte de navegador: as respostas vêm de um servidor em loopback (tests/e2e/domain-stub.mjs), o que permite ligar e desligar
 * "o DNS do lojista" dentro do teste. Só vale nos serviços descartáveis (E2E_ISOLATED_SUPABASE=1).
 */
export type DnsRecordType = "TXT" | "A" | "CNAME";

export type DnsLookupResult =
  | { outcome: "ok"; values: string[] }
  | { outcome: "empty" }
  | { outcome: "error"; reason: "timeout" | "dns_error" };

const DNS_LOOKUP_TIMEOUT_MS = 5_000;
const TIMEOUT_MESSAGE = "dns lookup timed out";

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(TIMEOUT_MESSAGE)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Um TXT pode chegar dividido em vários `<character-string>` de até 255 bytes (RFC 1035 §3.3.14): concatenar antes de comparar. */
function joinTxtSegments(segments: string[]): string {
  return segments.join("");
}

async function stubLookup(stubUrl: string, name: string, type: DnsRecordType): Promise<DnsLookupResult> {
  try {
    const response = await withTimeout(fetch(`${stubUrl.replace(/\/$/, "")}/dns?type=${type}&name=${encodeURIComponent(name)}`), DNS_LOOKUP_TIMEOUT_MS);
    if (!response.ok) return { outcome: "error", reason: "dns_error" };
    const body = (await response.json()) as { values?: string[]; error?: boolean };
    if (body.error) return { outcome: "error", reason: "dns_error" };
    return body.values && body.values.length > 0 ? { outcome: "ok", values: body.values } : { outcome: "empty" };
  } catch {
    return { outcome: "error", reason: "dns_error" };
  }
}

export async function lookupDnsRecords(name: string, type: DnsRecordType): Promise<DnsLookupResult> {
  const stubUrl = process.env.E2E_ISOLATED_SUPABASE === "1" ? process.env.E2E_DOMAIN_STUB_URL : undefined;
  if (stubUrl) return stubLookup(stubUrl, name, type);

  try {
    let values: string[];
    if (type === "TXT") values = (await withTimeout(resolveTxt(name), DNS_LOOKUP_TIMEOUT_MS)).map(joinTxtSegments);
    else if (type === "A") values = await withTimeout(resolve4(name), DNS_LOOKUP_TIMEOUT_MS);
    else values = await withTimeout(resolveCname(name), DNS_LOOKUP_TIMEOUT_MS);
    // Resposta sem erro e sem registros continua "ok" com lista vazia (existe o nome, não há o registro); "empty" é só NXDOMAIN/ENODATA.
    return { outcome: "ok", values };
  } catch (err) {
    if (err instanceof Error && err.message === TIMEOUT_MESSAGE) return { outcome: "error", reason: "timeout" };
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOTFOUND" || code === "ENODATA") return { outcome: "empty" };
    // SERVFAIL, ETIMEOUT do resolver, ECONNREFUSED, resposta malformada: erro transitório, nunca o detalhe bruto.
    return { outcome: "error", reason: "dns_error" };
  }
}
