"use client";

import Link from "next/link";
import { useActionState } from "react";

import { saveChallenge } from "@/components/painel/domain-challenge-store";
import { DomainSetupCard } from "@/components/painel/domain-setup-card";
import { SubmitButton } from "@/components/ui/submit-button";
import { TextField } from "@/components/ui/text-field";
import { addCustomDomainAction, type TenantDomainRow } from "@/features/settings/domain-actions";
import { initialDomainActionState, type DomainActionState } from "@/features/settings/domain-schema";
import { startDomainVerification } from "@/features/settings/domain-verification-actions";

/**
 * Domínio próprio: um cadastro e, logo depois, os registros para copiar. Cadastrar já gera o desafio de posse (o valor do TXT
 * fica só na aba do navegador, veja `domain-challenge-store`), então o lojista cai direto na etapa 2 sem mais um clique.
 */
export function DomainSettingsForm({ canEdit, domains, pollScale = 1 }: { canEdit: boolean; domains: TenantDomainRow[]; pollScale?: number }) {
  const [state, formAction] = useActionState(async (previous: DomainActionState, formData: FormData): Promise<DomainActionState> => {
    const result = await addCustomDomainAction(previous, formData);
    if (result.status === "success" && result.domainId) {
      const started = await startDomainVerification(result.domainId);
      if (started.success && started.verificationToken) saveChallenge(result.domainId, { value: started.verificationToken, expiresAt: started.expiresAt ?? null });
    }
    return result;
  }, initialDomainActionState);

  const customDomains = domains.filter((d) => d.domainType === "custom");
  const platformDomains = domains.filter((d) => d.domainType !== "custom");

  return (
    <div className="flex flex-col gap-6">
      {platformDomains.length > 0 ? (
        <div className="flex flex-col gap-1 rounded-xl border border-line bg-panel p-4 md:p-5" data-testid="domain-platform-address">
          <p className="font-label text-label-md text-fg">Endereço padrão da sua loja</p>
          {platformDomains.map((d) => (
            <p className="break-all font-body text-body-sm text-fg-muted" key={d.id}>{d.domain}</p>
          ))}
          <p className="font-body text-body-sm text-fg-muted">Continua funcionando. Quando o domínio próprio estiver no ar, quem abrir este endereço é levado para ele.</p>
        </div>
      ) : null}

      {customDomains.length > 0 ? (
        <ul className="flex flex-col gap-4">
          {customDomains.map((d) => (
            <DomainSetupCard canEdit={canEdit} domain={d} key={d.id} pollScale={pollScale} />
          ))}
        </ul>
      ) : null}

      {canEdit ? (
        <form action={formAction} className="flex flex-col gap-4 rounded-xl border border-line bg-panel p-4 md:p-5" data-testid="domain-add-form">
          <div>
            <h2 className="font-headline text-headline-sm text-fg">{customDomains.length > 0 ? "Adicionar outro domínio" : "1. Seu domínio"}</h2>
            <p className="mt-1 font-body text-body-sm text-fg-muted">
              Digite o endereço que você comprou, sem http:// (por exemplo, minhaloja.com.br). Em seguida mostramos os registros para copiar, acima desta caixa.
            </p>
          </div>
          <TextField error={state.fieldErrors?.domain} icon="language" id="domain" label="Seu domínio" name="domain" placeholder="minhaloja.com.br" type="text" />

          {state.status === "error" && state.message ? (
            <p className="rounded-lg border border-critical/40 bg-critical-bg px-3 py-2 font-body text-body-sm text-critical" role="alert">
              {state.message}
            </p>
          ) : null}
          {state.status === "success" ? <p className="font-body text-body-sm text-success" role="status">{state.message}</p> : null}

          <div>
            <SubmitButton pendingLabel="Cadastrando…" result={state}>Cadastrar domínio</SubmitButton>
          </div>
        </form>
      ) : (
        <p className="font-body text-body-sm text-fg-muted">
          Só quem pode alterar as configurações da loja cadastra domínios. <Link className="underline" href="/painel/configuracoes">Voltar às configurações</Link>
        </p>
      )}
    </div>
  );
}
