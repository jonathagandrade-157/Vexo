"use client";

import { useActionState } from "react";

import { RecoveryCodesList } from "@/components/mfa/enroll-panel";
import { SubmitButton } from "@/components/ui/submit-button";
import { TextField } from "@/components/ui/text-field";
import { disableMfaAction, regenerateRecoveryCodesAction, type CodesState } from "@/features/mfa/actions";
import { initialMfaFormState } from "@/features/mfa/form-state";

const ALERT = "rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error";
const CARD = "space-y-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6";
const initialCodes: CodesState = { status: "idle" };

/** K2 — com o 2FA ligado: trocar os códigos de recuperação e (só lojista) desligar. As duas ações pedem um código novo do aplicativo. */
export function ManageMfaPanel({ remainingCodes, canDisable }: { remainingCodes: number | null; canDisable: boolean }) {
  const [codes, codesAction] = useActionState(regenerateRecoveryCodesAction, initialCodes);
  const [disabled, disableAction] = useActionState(disableMfaAction, initialMfaFormState);

  return (
    <div className="space-y-4">
      <form action={codesAction} className={CARD} data-testid="mfa-regenerate-form" noValidate>
        <h3 className="font-headline text-headline-sm text-on-surface">Códigos de recuperação</h3>
        <p className="font-body text-body-sm text-on-surface-variant">
          {remainingCodes === null ? "Não foi possível contar os códigos restantes." : `Restam ${remainingCodes} de 10 códigos.`} Gerar novos invalida os atuais.
        </p>
        <TextField autoComplete="one-time-code" icon="lock" id="regen-code" inputMode="numeric" label="Código do aplicativo" maxLength={7} name="code" placeholder="000000" />
        {codes.status === "error" ? (
          <p className={ALERT} role="alert">
            {codes.message}
          </p>
        ) : null}
        {codes.status === "ok" ? (
          <div className="space-y-2" data-testid="mfa-regenerated">
            <p className="font-body text-body-sm text-on-surface">Guarde estes códigos agora: eles não aparecem de novo.</p>
            <RecoveryCodesList codes={codes.recoveryCodes} />
          </div>
        ) : null}
        <SubmitButton pendingLabel="Gerando…" variant="secondary">
          Gerar novos códigos
        </SubmitButton>
      </form>

      {canDisable ? (
        <form action={disableAction} className={CARD} data-testid="mfa-disable-form" noValidate>
          <h3 className="font-headline text-headline-sm text-on-surface">Desativar verificação em duas etapas</h3>
          <p className="font-body text-body-sm text-on-surface-variant">Sua conta volta a pedir só a senha. Confirme com um código do aplicativo.</p>
          <TextField autoComplete="one-time-code" icon="lock" id="disable-code" inputMode="numeric" label="Código do aplicativo" maxLength={7} name="code" placeholder="000000" />
          {disabled.status === "error" && disabled.message ? (
            <p className={ALERT} role="alert">
              {disabled.message}
            </p>
          ) : null}
          <SubmitButton pendingLabel="Desativando…" variant="danger">
            Desativar
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}
