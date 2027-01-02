"use client";

import { useActionState, useState } from "react";

import { SubmitButton } from "@/components/ui/submit-button";
import { TextField } from "@/components/ui/text-field";
import { signOutAction } from "@/features/auth/sign-out-action";
import { redeemRecoveryCodeAction, verifyCodeAction } from "@/features/mfa/actions";
import { initialMfaFormState } from "@/features/mfa/form-state";

const ALERT = "rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error";
const LINK = "min-h-11 font-label text-label-md text-accent-fg transition-colors hover:underline";

/** K2 — segundo passo do login: o código do aplicativo (ou, sem o aparelho, um código de recuperação). */
export function VerifyForm() {
  const [mode, setMode] = useState<"code" | "recovery">("code");
  const [code, codeAction] = useActionState(verifyCodeAction, initialMfaFormState);
  const [recovery, recoveryAction] = useActionState(redeemRecoveryCodeAction, initialMfaFormState);

  return (
    <div className="space-y-5">
      {mode === "code" ? (
        <form action={codeAction} className="space-y-5 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6" data-testid="mfa-verify-form" noValidate>
          <TextField autoComplete="one-time-code" icon="lock" id="code" inputMode="numeric" label="Código do aplicativo" maxLength={7} name="code" placeholder="000000" />
          {code.status === "error" && code.message ? (
            <p className={ALERT} data-testid="mfa-verify-error" role="alert">
              {code.message}
            </p>
          ) : null}
          <SubmitButton fullWidth pendingLabel="Conferindo…">
            Entrar
          </SubmitButton>
        </form>
      ) : (
        <form action={recoveryAction} className="space-y-5 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6" data-testid="mfa-recovery-form" noValidate>
          <p className="font-body text-body-sm text-on-surface-variant">
            Use um dos códigos de recuperação que você guardou. Ele vale uma vez: depois dele, o 2FA da conta é removido e você ativa de novo.
          </p>
          <TextField autoComplete="off" icon="lock" id="recovery" label="Código de recuperação" maxLength={16} name="recovery" placeholder="XXXXX-XXXXX" />
          {recovery.status === "error" && recovery.message ? (
            <p className={ALERT} data-testid="mfa-recovery-error" role="alert">
              {recovery.message}
            </p>
          ) : null}
          <SubmitButton fullWidth pendingLabel="Conferindo…">
            Usar código de recuperação
          </SubmitButton>
        </form>
      )}
      <div className="flex flex-col items-start gap-1">
        <button className={LINK} data-testid="mfa-toggle-recovery" onClick={() => setMode(mode === "code" ? "recovery" : "code")} type="button">
          {mode === "code" ? "Perdi o acesso ao aplicativo" : "Voltar ao código do aplicativo"}
        </button>
        <form action={signOutAction}>
          <button className={LINK} type="submit">
            Sair
          </button>
        </form>
      </div>
    </div>
  );
}
