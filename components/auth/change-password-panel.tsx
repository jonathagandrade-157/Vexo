"use client";

import { useActionState, useEffect, useState } from "react";

import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { SubmitButton } from "@/components/ui/submit-button";
import { TextField } from "@/components/ui/text-field";
import {
  changePasswordWithCodeAction,
  changePasswordWithCurrentAction,
  requestChangeCodeAction,
} from "@/features/auth/password-change/actions";
import { initialChangePasswordState } from "@/features/auth/schema";

type Method = "current" | "code";

const ALERT = "rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error";
const OK = "rounded-lg border border-success/30 bg-success-bg px-4 py-2 text-body-sm text-success";

/**
 * K0 — trocar a senha com a sessão aberta (lojista e master). Duas formas de
 * provar quem é: a senha atual, ou um código de 6 dígitos enviado ao e-mail
 * da conta. A conta é sempre a da sessão: nenhum campo de e-mail aqui.
 */
export function ChangePasswordPanel() {
  const [method, setMethod] = useState<Method>("current");
  const [current, currentAction] = useActionState(changePasswordWithCurrentAction, initialChangePasswordState);
  const [requested, requestAction] = useActionState(requestChangeCodeAction, initialChangePasswordState);
  const [withCode, codeAction] = useActionState(changePasswordWithCodeAction, initialChangePasswordState);
  const [seconds, setSeconds] = useState(0);
  const [lastRequest, setLastRequest] = useState(requested);

  if (requested !== lastRequest) {
    setLastRequest(requested);
    if (requested.waitSeconds) setSeconds(requested.waitSeconds);
  }
  useEffect(() => {
    if (seconds <= 0) return;
    const timer = window.setTimeout(() => setSeconds((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [seconds]);

  const done = current.status === "success" ? current : withCode.status === "success" ? withCode : null;
  if (done) {
    return (
      <p className={OK} data-testid="change-password-done" role="status">
        {done.message}
      </p>
    );
  }

  const codeSent = requested.codeSent === true || withCode.codeSent === true;

  return (
    <div className="flex max-w-[480px] flex-col gap-6" data-testid="change-password">
      <div aria-label="Como confirmar que é você" className="flex gap-2" role="group">
        {(
          [
            ["current", "Usar a senha atual"],
            ["code", "Receber um código por e-mail"],
          ] as const
        ).map(([key, label]) => (
          <button
            aria-pressed={method === key}
            className={`min-h-11 rounded-lg border px-4 font-label text-label-md transition-colors ${method === key ? "border-primary bg-primary/10 text-on-surface" : "border-outline-variant/50 text-on-surface-variant hover:border-primary/50"}`}
            data-testid={`change-password-method-${key}`}
            key={key}
            onClick={() => setMethod(key)}
            type="button"
          >
            {label}
          </button>
        ))}
      </div>

      {method === "current" ? (
        <form action={currentAction} className="space-y-5 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6" noValidate>
          <TextField autoComplete="current-password" error={current.fieldErrors?.currentPassword} icon="lock" id="currentPassword" label="Senha atual" name="currentPassword" type="password" />
          <TextField autoComplete="new-password" error={current.fieldErrors?.password} icon="lock" id="password" label="Nova senha" name="password" type="password" />
          <TextField autoComplete="new-password" error={current.fieldErrors?.confirmPassword} icon="lock" id="confirmPassword" label="Confirme a nova senha" name="confirmPassword" type="password" />
          {current.status === "error" && current.message ? (
            <p className={ALERT} role="alert">
              {current.message}
            </p>
          ) : null}
          <TurnstileWidget action="change_password" resetSignal={current} />
          <SubmitButton fullWidth pendingLabel="Salvando…">Alterar senha</SubmitButton>
        </form>
      ) : (
        <div className="space-y-5 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6">
          <form action={requestAction} className="space-y-3">
            <p className="font-body text-body-sm text-on-surface-variant">Enviamos um código de 6 dígitos para o e-mail da sua conta. Ele vale por 10 minutos.</p>
            <TurnstileWidget action="change_password_code" resetSignal={requested} />
            {requested.message ? (
              <p className={requested.status === "error" ? ALERT : OK} data-testid="change-password-code-status" role={requested.status === "error" ? "alert" : "status"}>
                {requested.message}
              </p>
            ) : null}
            <button
              className="min-h-11 rounded-lg border border-outline-variant/50 px-4 font-label text-label-md text-on-surface transition-colors hover:border-primary/50 disabled:cursor-not-allowed disabled:text-on-surface-variant"
              data-testid="change-password-send-code"
              disabled={seconds > 0}
              type="submit"
            >
              {seconds > 0 ? `Enviar outro código em ${seconds} s` : codeSent ? "Enviar outro código" : "Enviar código"}
            </button>
          </form>

          {codeSent ? (
            <form action={codeAction} className="space-y-5" noValidate>
              <TextField autoComplete="one-time-code" error={withCode.fieldErrors?.code} icon="lock" id="code" inputMode="numeric" label="Código de 6 dígitos" maxLength={8} name="code" placeholder="000000" />
              <TextField autoComplete="new-password" error={withCode.fieldErrors?.password} icon="lock" id="codePassword" label="Nova senha" name="password" type="password" />
              <TextField autoComplete="new-password" error={withCode.fieldErrors?.confirmPassword} icon="lock" id="codeConfirmPassword" label="Confirme a nova senha" name="confirmPassword" type="password" />
              {withCode.status === "error" && withCode.message ? (
                <p className={ALERT} role="alert">
                  {withCode.message}
                </p>
              ) : null}
              <SubmitButton fullWidth pendingLabel="Salvando…">Alterar senha</SubmitButton>
            </form>
          ) : null}
        </div>
      )}
    </div>
  );
}
