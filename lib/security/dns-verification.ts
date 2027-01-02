import { domainChallengeHashMatches, hashDomainChallenge } from "./domain-challenge";
import { lookupDnsRecords } from "./dns-lookup";

/**
 * D17.3.2 — consulta DNS TXT real do desafio de verificação de domínio
 * (método aprovado em D17.3.0: exclusivamente `dns_txt`, nunca HTTP —
 * ver `docs/architecture/vexo-arquitetura-tecnica.md` §18.1: uma consulta
 * DNS não estabelece conexão arbitrária para um host escolhido pelo
 * lojista da forma que um `fetch()` faria, então o risco clássico de
 * SSRF não se aplica aqui da mesma forma — mesmo assim, nenhuma
 * interpolação de `domain` em comando de shell, e timeout curto).
 *
 * `node:dns/promises` — nenhuma dependência nova, mesma filosofia já
 * demonstrada no projeto (rate limiting em Postgres em vez de Redis,
 * etc.): usar o que a runtime já oferece antes de adicionar uma lib.
 */

/** `_vexo-challenge.<domain>` — nome fixo do registro esperado (D17.3.0 §D). */
const DNS_CHALLENGE_LABEL = "_vexo-challenge";

/**
 * Monta o nome do registro TXT esperado a partir do domínio já
 * normalizado (lowercase, sem protocolo/porta — `customDomainSchema`,
 * D17.2, já garante isso antes de o domínio chegar ao banco). Remove um
 * eventual ponto final (forma absoluta de FQDN) antes de montar o nome,
 * para nunca produzir `_vexo-challenge.exemplo.com..` por engano.
 */
export function buildChallengeRecordName(domain: string): string {
  const normalized = domain.trim().toLowerCase().replace(/\.$/, "");
  return `${DNS_CHALLENGE_LABEL}.${normalized}`;
}

export type DnsChallengeCheckResult =
  | { outcome: "match" }
  | { outcome: "no_match" }
  | { outcome: "not_found" }
  | { outcome: "error"; reason: "timeout" | "dns_error" };

/**
 * Consulta `_vexo-challenge.<domain>` e verifica se ALGUM registro TXT
 * encontrado corresponde ao challenge esperado — nunca assume que existe
 * só um TXT (um domínio pode ter vários, por qualquer motivo do
 * lojista), nunca compara com `===` (usa `domainChallengeHashMatches`,
 * timing-safe). Como o banco só guarda o hash (D17.3.1), a comparação é
 * sempre: hash(valor encontrado) vs. hash armazenado — nunca o token
 * puro é comparado diretamente com o hash.
 *
 * Nunca lança: todo erro de DNS (NXDOMAIN, SERVFAIL, timeout, etc.) vira
 * um resultado categorizado — quem chama decide o que fazer (D17.3.0 §F:
 * nenhum desses casos deve ativar o domínio nem derrubar a aplicação).
 */
export async function checkDomainChallengeTxt(domain: string, expectedTokenHash: string): Promise<DnsChallengeCheckResult> {
  const recordName = buildChallengeRecordName(domain);

  const lookup = await lookupDnsRecords(recordName, "TXT");
  if (lookup.outcome === "empty") return { outcome: "not_found" };
  if (lookup.outcome === "error") return { outcome: "error", reason: lookup.reason };

  for (const raw of lookup.values) {
    const value = raw.trim().toLowerCase();
    if (!value) continue;
    if (domainChallengeHashMatches(hashDomainChallenge(value), expectedTokenHash)) {
      return { outcome: "match" };
    }
  }

  return { outcome: "no_match" };
}
