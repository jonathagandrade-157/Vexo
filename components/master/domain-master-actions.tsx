"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { DomainRecheckButton } from "@/components/master/domain-recheck-button";
import { connectDomainAction, recheckDomainAction, removeDomainAction, type RecheckDomainState } from "@/features/master/domains-actions";

const BUTTON = "inline-flex min-h-11 items-center rounded-lg border border-outline-variant/50 px-4 font-label text-label-md text-on-surface transition-colors hover:border-tertiary/50 disabled:opacity-60";

/**
 * Ações do master sobre o domínio de uma loja: verificar agora, conectar à Vercel (quando cabe) e remover (com confirmação).
 * Quem é suporte nem recebe este componente.
 */
export function DomainMasterActions({ domainId, domain, canConnect, verifyLabel = "Verificar agora" }: { domainId: string; domain: string; canConnect: boolean; verifyLabel?: string }) {
  const router = useRouter();
  const [connecting, startConnect] = useTransition();
  // A resposta do "Conectar" mora aqui (e não no botão): depois de conectar o botão some, e a frase precisa continuar na tela.
  const [connectResult, setConnectResult] = useState<RecheckDomainState | null>(null);
  return (
    <div className="flex flex-col items-start gap-2 md:items-end">
      <div className="flex flex-wrap gap-2 md:justify-end">
        <DomainRecheckButton action={recheckDomainAction.bind(null, domainId)} domain={domain} label={verifyLabel} />
        {canConnect ? (
          <button
            aria-label={`Conectar à Vercel: ${domain}`}
            className={BUTTON}
            data-testid="domain-connect"
            disabled={connecting}
            onClick={() =>
              startConnect(async () => {
                setConnectResult(await connectDomainAction(domainId));
                router.refresh();
              })
            }
            type="button"
          >
            {connecting ? "Conectando…" : "Conectar à Vercel"}
          </button>
        ) : null}
        <div>
          <ConfirmDialog
            confirmLabel="Remover domínio"
            description={`O domínio ${domain} deixa de abrir esta loja e sai da Vercel, se estiver conectado. A loja continua no endereço padrão e pode cadastrar o domínio de novo. A ação fica registrada na auditoria.`}
            onConfirm={() => removeDomainAction(domainId)}
            onConfirmed={() => router.refresh()}
            title={`Remover ${domain}?`}
            trigger={<span className={BUTTON} data-testid="domain-remove">Remover</span>}
          />
        </div>
      </div>
      <p aria-live="polite" className={connectResult?.status === "error" ? "font-body text-body-sm text-error" : "font-body text-body-sm text-on-surface-variant"} data-testid="domain-connect-result" role="status">
        {connectResult?.message ?? ""}
      </p>
    </div>
  );
}
