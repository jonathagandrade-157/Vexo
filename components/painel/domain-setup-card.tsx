"use client";

import { useCallback, useEffect, useRef, useState, useTransition, type KeyboardEvent } from "react";

import { clearChallenge, saveChallenge, useStoredChallenge } from "@/components/painel/domain-challenge-store";
import { buttonClassName } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Icon } from "@/components/ui/icon";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import type { TenantDomainRow } from "@/features/settings/domain-actions";
import {
  buildExpectedRecords,
  shouldPoll,
  pollDelayMs,
  PROVIDER_GUIDES,
  RECORD_CHECK_LABELS,
  type DomainPhase,
  type RecordCheck,
  type RecordState,
} from "@/features/settings/domain-setup";
import { enableAlternateRedirect, refreshDomainSetup, type DomainSetupView } from "@/features/settings/domain-setup-actions";
import { startDomainVerification } from "@/features/settings/domain-verification-actions";
import { formatBrasilia } from "@/lib/date/brasilia";

const PHASE_TONE: Record<DomainPhase, StatusTone> = {
  awaiting_dns: "warning",
  verifying: "warning",
  issuing_certificate: "brand",
  live: "success",
  error: "critical",
  manual: "neutral",
};

const CHECK_TONE: Record<RecordCheck, StatusTone> = { found: "success", waiting: "neutral", different: "critical", unknown: "warning" };
const CHECK_ICON: Record<RecordCheck, "check_circle" | "hourglass_empty" | "close" | "warning"> = {
  found: "check_circle",
  waiting: "hourglass_empty",
  different: "close",
  unknown: "warning",
};

const STEPS = ["Seu domínio", "Copie estes registros", "Pronto, estamos verificando"] as const;

function currentStep(phase: DomainPhase | null): 1 | 2 | 3 {
  if (phase === "verifying" || phase === "issuing_certificate" || phase === "live") return 3;
  return 2;
}

/**
 * Parte H — um domínio, uma tela: passos numerados, todos os registros de uma vez (com "Copiar"), guia por provedor,
 * conferência automática (a cada 30 s no começo, crescendo, por 10 minutos) e depois só pelo "Verificar agora".
 *
 * Toda consulta (DNS, Vercel) acontece no servidor, dentro das Server Actions. O valor do TXT de posse fica só na memória da
 * aba (veja `domain-challenge-store`); o servidor guarda só o hash.
 */
export function DomainSetupCard({ domain, canEdit, pollScale = 1 }: { domain: TenantDomainRow; canEdit: boolean; pollScale?: number }) {
  const challenge = useStoredChallenge(domain.id);
  const [view, setView] = useState<DomainSetupView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isChecking, startCheck] = useTransition();
  const [isStarting, startStart] = useTransition();
  const [isAlternate, startAlternate] = useTransition();
  const [providerId, setProviderId] = useState<string>(PROVIDER_GUIDES[0]!.id);
  const [pollExhausted, setPollExhausted] = useState(false);
  const attempt = useRef(0);

  const refresh = useCallback(() => {
    startCheck(async () => {
      const result = await refreshDomainSetup(domain.id);
      if (result.success) {
        setError(null);
        setView(result.view);
        if (result.view.status === "active") clearChallenge(domain.id);
      } else {
        setError(result.error);
      }
    });
  }, [domain.id]);

  // Uma conferência ao abrir a tela (também mantém em dia o estado guardado para quem só passa por aqui).
  useEffect(() => {
    refresh();
  }, [refresh]);

  // Conferência automática: só enquanto falta algo acontecer e só pelas tentativas do cronograma.
  const waiting = view ? shouldPoll(view.phase) : false;
  useEffect(() => {
    if (!waiting) return;
    const delay = pollDelayMs(attempt.current, pollScale);
    if (delay === null) {
      setPollExhausted(true);
      return;
    }
    const timer = setTimeout(() => {
      attempt.current += 1;
      refresh();
    }, delay);
    return () => clearTimeout(timer);
  }, [view, waiting, pollScale, refresh]);

  function handleCheckNow() {
    setPollExhausted(false);
    refresh();
  }

  function handleRegenerate() {
    setError(null);
    startStart(async () => {
      const result = await startDomainVerification(domain.id);
      if (!result.success || !result.verificationToken) {
        setError(result.error ?? "Não foi possível gerar os registros. Tente novamente.");
        return;
      }
      saveChallenge(domain.id, { value: result.verificationToken, expiresAt: result.expiresAt ?? null });
      attempt.current = 0;
      setPollExhausted(false);
      refresh();
    });
  }

  function handleAlternate() {
    setError(null);
    startAlternate(async () => {
      const result = await enableAlternateRedirect(domain.id);
      if (!result.success) setError(result.error ?? "Não foi possível incluir o outro endereço agora.");
      refresh();
    });
  }

  // Antes da primeira resposta do servidor, mostra o que já dá para saber sem consultar nada.
  const records: RecordState[] =
    view?.records ??
    buildExpectedRecords({ domain: domain.domain, txt: challenge ? { fqdn: `_vexo-challenge.${domain.domain}`, value: challenge.value } : null, cname: null, ipv4: null }).map((r) => ({
      ...r,
      check: "waiting" as const,
      found: [],
    }));
  const phase = view?.phase.phase ?? null;
  const busy = isChecking || isStarting || isAlternate;
  const status = view?.status ?? domain.status;
  const step = currentStep(phase);
  const txtMissing = status !== "active" && !challenge;
  const showRegenerate = canEdit && (txtMissing || view?.phase.action === "regenerate");
  const guide = PROVIDER_GUIDES.find((g) => g.id === providerId) ?? PROVIDER_GUIDES[0]!;

  const isLive = phase === "live";
  const recordsBlock = (records.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h4 className="font-label text-label-md text-fg">Registros para copiar no seu provedor</h4>
          <table className="block w-full border-collapse md:table" data-testid="domain-records">
            <thead className="sr-only md:table-header-group md:not-sr-only">
              <tr className="md:table-row">
                {["Tipo", "Nome", "Valor", "Situação"].map((heading) => (
                  <th className="px-2 py-2 text-left font-label text-label-sm text-fg-muted" key={heading} scope="col">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="block md:table-row-group">
              {records.map((record) => {
                const value = record.key === "txt" ? (challenge?.value ?? "") : record.value;
                return (
                  <tr className="mb-3 block rounded-lg border border-line p-3 md:mb-0 md:table-row md:rounded-none md:border-0 md:border-t md:p-0" data-check={record.check} data-record={record.key} data-required={record.required} key={record.key} data-testid={`domain-record-${record.key}`}>
                    <td className="block py-1 md:table-cell md:px-2 md:py-3 md:align-top">
                      <span className="font-label text-label-md text-fg">{record.type}</span>
                      <span className="ml-2 font-body text-body-sm text-fg-muted md:hidden">{record.required ? "" : "(opcional)"}</span>
                    </td>
                    <td className="block py-1 md:table-cell md:px-2 md:py-3 md:align-top">
                      <span className="block font-label text-label-sm text-fg-muted md:hidden">Nome</span>
                      <span className="break-all font-body text-body-sm text-fg" data-testid={`domain-record-${record.key}-host`}>{record.host}</span>
                      <div className="mt-1">
                        <CopyButton data-testid={`domain-copy-${record.key}-host`} failedNotice="Não deu para copiar. Selecione o nome acima e copie." label="Copiar nome" size="sm" value={record.host} />
                      </div>
                    </td>
                    <td className="block py-1 md:table-cell md:px-2 md:py-3 md:align-top">
                      <span className="block font-label text-label-sm text-fg-muted md:hidden">Valor</span>
                      {value ? (
                        <>
                          <span className="break-all font-body text-body-sm text-fg" data-testid={`domain-record-${record.key}-value`}>{value}</span>
                          <div className="mt-1">
                            <CopyButton data-testid={`domain-copy-${record.key}-value`} failedNotice="Não deu para copiar. Selecione o valor acima e copie." label="Copiar valor" size="sm" value={value} />
                          </div>
                        </>
                      ) : (
                        <span className="font-body text-body-sm text-fg-muted" data-testid={`domain-record-${record.key}-value`}>
                          {status === "active" ? "Já confirmado." : "O valor aparece só uma vez. Gere registros novos para vê-lo de novo."}
                        </span>
                      )}
                    </td>
                    <td className="block py-1 md:table-cell md:px-2 md:py-3 md:align-top">
                      <span className="block font-label text-label-sm text-fg-muted md:hidden">Situação</span>
                      <StatusBadge badge={record.check} tone={CHECK_TONE[record.check]}>
                        <Icon name={CHECK_ICON[record.check]} size={14} />
                        {RECORD_CHECK_LABELS[record.check]}
                      </StatusBadge>
                      {record.check === "different" && record.found.length > 0 ? (
                        <span className="mt-1 block break-all font-body text-body-sm text-fg-muted" data-testid={`domain-record-${record.key}-found`}>
                          Encontramos: {record.found.join(", ")}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null);
  const providersBlock = (
<div className="flex flex-col gap-3" data-testid="domain-providers">
        <h4 className="font-label text-label-md text-fg">Como fazer no seu provedor</h4>
        <div aria-label="Provedor de DNS" className="flex flex-wrap gap-2" role="tablist">
          {PROVIDER_GUIDES.map((item, index) => (
            <button
              aria-controls={`provider-panel-${domain.id}`}
              aria-selected={item.id === providerId}
              className={`min-h-9 rounded-button border px-3 font-label text-label-md ${item.id === providerId ? "border-accent bg-raised text-fg" : "border-line text-fg-muted hover:bg-raised"}`}
              data-testid={`domain-provider-tab-${item.id}`}
              id={`provider-tab-${domain.id}-${item.id}`}
              key={item.id}
              onClick={() => setProviderId(item.id)}
              onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                event.preventDefault();
                const next = PROVIDER_GUIDES[(index + (event.key === "ArrowRight" ? 1 : PROVIDER_GUIDES.length - 1)) % PROVIDER_GUIDES.length]!;
                setProviderId(next.id);
                document.getElementById(`provider-tab-${domain.id}-${next.id}`)?.focus();
              }}
              role="tab"
              tabIndex={item.id === providerId ? 0 : -1}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </div>
        <div aria-labelledby={`provider-tab-${domain.id}-${guide.id}`} className="flex flex-col gap-2 rounded-lg border border-line p-3" data-testid="domain-provider-panel" id={`provider-panel-${domain.id}`} role="tabpanel">
          <ol className="list-decimal space-y-1 pl-5 font-body text-body-sm text-fg">
            {guide.steps.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
          {guide.note ? (
            <p className="flex items-start gap-2 font-body text-body-sm text-fg-muted" data-testid="domain-provider-note">
              <Icon className="mt-0.5" name="info" size={16} />
              {guide.note}
            </p>
          ) : null}
        </div>
      </div>
  );

  return (
    <li className="flex flex-col gap-5 rounded-xl border border-line bg-panel p-4 md:p-5" data-domain={domain.domain} data-phase={phase ?? "loading"} data-testid="domain-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="break-all font-headline text-headline-sm text-fg">
          {domain.domain}
          {domain.isPrimary ? <span className="ml-2 whitespace-nowrap font-body text-body-sm text-fg-muted">(principal)</span> : null}
        </h3>
        {view ? <StatusBadge badge={view.phase.phase} tone={PHASE_TONE[view.phase.phase]}>{view.phase.title}</StatusBadge> : <StatusBadge tone="neutral">Conferindo…</StatusBadge>}
      </div>

      <ol aria-label="Etapas" className="grid gap-2 sm:grid-cols-3" data-testid="domain-steps">
        {STEPS.map((label, index) => {
          const number = index + 1;
          const state = phase === "live" || number < step ? "done" : number === step ? "current" : "todo";
          return (
            <li
              aria-current={state === "current" ? "step" : undefined}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 font-label text-label-md ${state === "current" ? "border-accent bg-raised text-fg" : "border-line text-fg-muted"}`}
              data-state={state}
              data-step={number}
              key={label}
            >
              <span className="grid size-6 shrink-0 place-items-center rounded-full border border-line font-label text-label-sm">{state === "done" ? <Icon name="check" size={14} /> : number}</span>
              <span>{label}</span>
            </li>
          );
        })}
      </ol>

      <div aria-live="polite" className="flex flex-col gap-1 rounded-lg bg-raised p-3" data-testid="domain-phase" role="status">
        <p className="font-label text-label-md text-fg" data-testid="domain-phase-title">{view ? view.phase.title : "Conferindo o domínio…"}</p>
        <p className="font-body text-body-sm text-fg-muted" data-testid="domain-phase-detail">
          {view ? view.phase.detail : "Estamos consultando o DNS e a conexão da sua loja."}
        </p>
        {view?.phase.phase === "live" ? (
          <a className="w-fit font-label text-label-md text-accent-fg underline" data-testid="domain-live-link" href={`https://${domain.domain}`} rel="noopener noreferrer" target="_blank">
            Abrir a loja em https://{domain.domain}
          </a>
        ) : null}
      </div>

      {error ? (
        <p className="rounded-lg border border-critical/40 bg-critical-bg px-3 py-2 font-body text-body-sm text-critical" data-testid="domain-error" role="alert">
          {error}
        </p>
      ) : null}

      {isLive ? <details className="rounded-lg border border-line p-3" data-testid="domain-details-records"><summary className="cursor-pointer font-label text-label-md text-fg">Ver os registros</summary><div className="mt-3">{recordsBlock}</div></details> : recordsBlock}

      {view && !view.vercelConfigured && view.status === "active" ? null : view && !view.vercelConfigured ? (
        <p className="font-body text-body-sm text-fg-muted" data-testid="domain-manual-note">
          Os registros de apontamento aparecem aqui assim que a conexão automática estiver pronta. Por enquanto, copie só o registro TXT.
        </p>
      ) : null}

      {showRegenerate ? (
        <div>
          <button className={buttonClassName({ variant: view?.phase.action === "regenerate" ? "primary" : "secondary", size: "sm" })} data-testid="domain-regenerate" disabled={busy} onClick={handleRegenerate} type="button">
            {isStarting ? "Gerando…" : "Gerar registros novos"}
          </button>
        </div>
      ) : null}

      {view?.alternate && canEdit ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line p-3" data-state={view.alternate.state} data-testid="domain-alternate">
          {view.alternate.state === "redirecting" ? (
            <p className="font-body text-body-sm text-fg">
              <span className="font-label text-label-md">{view.alternate.domain}</span> leva quem chegar por lá para <span className="font-label text-label-md">{domain.domain}</span>.
            </p>
          ) : (
            <>
              <p className="font-body text-body-sm text-fg-muted">
                Quer que <span className="font-label text-label-md text-fg">{view.alternate.domain}</span> também funcione? Ele leva o visitante para <span className="font-label text-label-md text-fg">{domain.domain}</span>. Recomendado: evita o cliente digitar um endereço que não abre.
              </p>
              <div>
                <button className={buttonClassName({ variant: "secondary", size: "sm" })} data-testid="domain-alt-enable" disabled={busy} onClick={handleAlternate} type="button">
                  {isAlternate ? "Incluindo…" : `Incluir ${view.alternate.domain}`}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          {canEdit ? (
            <button className={buttonClassName({ variant: "primary", size: "sm" })} data-testid="domain-check-now" disabled={busy} onClick={handleCheckNow} type="button">
              {isChecking ? "Verificando…" : "Verificar agora"}
            </button>
          ) : null}
          {view ? <span className="font-body text-body-sm text-fg-muted" data-testid="domain-checked-at">Última verificação às {formatBrasilia(view.checkedAt, "time")}</span> : null}
        </div>
        {waiting ? (
          <p className="font-body text-body-sm text-fg-muted" data-testid="domain-polling-note">
            {pollExhausted
              ? "Paramos de conferir sozinhos. Depois de ajustar o DNS, clique em Verificar agora."
              : "Conferimos sozinhos a cada 30 segundos, com intervalo crescente, por 10 minutos. A propagação do DNS pode levar até 24 horas."}
          </p>
        ) : null}
      </div>

      {isLive ? <details className="rounded-lg border border-line p-3" data-testid="domain-details-providers"><summary className="cursor-pointer font-label text-label-md text-fg">Como fazer no seu provedor</summary><div className="mt-3">{providersBlock}</div></details> : providersBlock}
    </li>
  );
}
