"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { DomainRecheckButton } from "@/components/master/domain-recheck-button";
import { connectDomainAction, recheckDomainAction, removeDomainAction, type RecheckDomainState } from "@/features/master/domains-actions";

const BUTTON = "inline-flex min-h-11 items-center rounded-lg border border-outline-variant/50 px-4 font-label text-label-md text-on-surface transition-colors hover:border-tertiary/50 disabled:opacity-60";

/** Conectar à Vercel: age pela loja, com a mesma regra do painel do lojista. Mostra a resposta ao lado. */
function ConnectButton({ domain, domainId }: { domain: string; domainId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<RecheckDomainState | null>(null);
  return (
    <div className="flex flex-col items-start gap-1.5 md:items-end">
      <button
        aria-label={`Conectar à Vercel: ${domain}`}
        className={BUTTON}
        data-testid="domain-connect"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setResult(await connectDomainAction(domainId));
            router.refresh();
          })
        }
        type="button"
      >
        {pending ? "Conectando…" : "Conectar à Vercel"}
      </button>
      <p aria-live="polite" className={result?.status === "error" ? "font-body text-body-sm text-error" : "font-body text-body-sm text-on-surface-variant"} data-testid="domain-connect-result" role="status">
        {result?.message ?? ""}
      </p>
    </div>
  );
}

/**
 * Ações do master sobre o domínio de uma loja: verificar agora, conectar à Vercel (quando cabe) e remover (com confirmação).
 * Quem é suporte nem recebe este componente.
 */
export function DomainMasterActions({ domainId, domain, canConnect, verifyLabel = "Verificar agora" }: { domainId: string; domain: string; canConnect: boolean; verifyLabel?: string }) {
  const router = useRouter();
  return (
    <div className="flex flex-col items-start gap-2 md:items-end">
      <div className="flex flex-wrap gap-2 md:justify-end">
        <DomainRecheckButton action={recheckDomainAction.bind(null, domainId)} domain={domain} label={verifyLabel} />
        {canConnect ? <ConnectButton domain={domain} domainId={domainId} /> : null}
        <div>
          <ConfirmDialog
            confirmLabel="Remover domínio"
            description={`O domínio ${domain} deixa de abrir esta loja e sai da Vercel, se estiver conectado. A loja continua no endereço padrão e pode cadastrar o domínio de novo. A ação fica registrada na auditoria.`}
            onConfirm={() => removeDomainAction(domainId)}
            onConfirmed={() => router.refresh()}
            title={`Remover ${domain}?`}
            trigger={<span aria-label={`Remover: ${domain}`} className={BUTTON} data-testid="domain-remove">Remover</span>}
          />
        </div>
      </div>
    </div>
  );
}
