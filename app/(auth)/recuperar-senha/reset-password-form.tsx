"use client";

import { useActionState, useEffect, useState } from "react";
import Link from "next/link";

import { TextField } from "@/components/ui/text-field";
import { SubmitButton } from "@/components/ui/submit-button";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { resetPasswordRequestAction, resetPasswordWithCodeAction } from "@/features/auth/actions";
import { initialResetPasswordRequestState, initialResetWithCodeState } from "@/features/auth/schema";
import { Icon } from "@/components/ui/icon";

/**
 * K0 — recuperação em duas telas: (1) e-mail → código de 6 dígitos no e-mail;
 * (2) código + nova senha. A tela 2 aparece depois de qualquer pedido aceito,
 * exista a conta ou não, e a mensagem de erro do código é sempre a mesma.
 */
export function ResetPasswordForm() {
  const [request, requestAction] = useActionState(resetPasswordRequestAction, initialResetPasswordRequestState);
  const [change, changeAction] = useActionState(resetPasswordWithCodeAction, initialResetWithCodeState);
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [lastRequest, setLastRequest] = useState(request);
  // Resposta "código invalidado" já tratada: um novo pedido aceito volta à tela do código.
  const [ackedChange, setAckedChange] = useState(change);

  // Derivado do resultado do pedido durante a renderização (sem efeito): avança para a tela do código.
  if (request !== lastRequest) {
    setLastRequest(request);
    if (request.email) setEmail(request.email);
    if (request.status === "success") {
      setStep("code");
      setSeconds(request.waitSeconds ?? 0);
      setAckedChange(change);
    }
  }
  const burned = change.burned === true && change !== ackedChange;

  useEffect(() => {
    if (seconds <= 0) return;
    const timer = window.setTimeout(() => setSeconds((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [seconds]);

  if (change.status === "success") {
    return (
      <div className="flex flex-col items-center gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6 text-center md:p-8" data-testid="recovery-done">
        <Icon name="check_circle" size={40} className="text-primary" />
        <p className="font-body text-body-md text-on-surface">{change.message}</p>
        <Link className="font-label text-label-md text-primary transition-colors hover:text-primary-fixed-dim" href="/login">
          Ir para o login
        </Link>
      </div>
    );
  }

  if (step === "code" && !burned) {
    return (
      <div className="space-y-4" data-testid="recovery-code-step">
        <form action={changeAction} className="relative space-y-6 overflow-hidden rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6 md:p-8" noValidate>
          <input name="email" type="hidden" value={email} />
          <p className="font-body text-body-sm text-on-surface-variant" data-testid="recovery-sent">
            {request.message}
          </p>
          <TextField autoComplete="one-time-code" error={change.fieldErrors?.code} icon="lock" id="code" inputMode="numeric" label="Código de 6 dígitos" maxLength={8} name="code" placeholder="000000" />
          <TextField autoComplete="new-password" error={change.fieldErrors?.password} icon="lock" id="password" label="Nova senha" name="password" placeholder="••••••••" type="password" />
          <TextField autoComplete="new-password" error={change.fieldErrors?.confirmPassword} icon="lock" id="confirmPassword" label="Confirme a nova senha" name="confirmPassword" placeholder="••••••••" type="password" />

          {change.status === "error" && change.message ? (
            <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error" role="alert">
              {change.message}
            </p>
          ) : null}

          <div className="pt-4">
            <SubmitButton fullWidth pendingLabel="Salvando…">Salvar nova senha</SubmitButton>
          </div>
        </form>

        <form action={requestAction} className="space-y-3 text-center">
          <input name="email" type="hidden" value={email} />
          <TurnstileWidget action="password_reset" resetSignal={request} />
          {request.status === "error" && request.message ? (
            <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error" role="alert">
              {request.message}
            </p>
          ) : null}
          <button className="min-h-11 font-label text-label-md text-primary transition-colors hover:text-primary-fixed-dim disabled:cursor-not-allowed disabled:text-on-surface-variant" data-testid="recovery-resend" disabled={seconds > 0} type="submit">
            {seconds > 0 ? `Pedir outro código em ${seconds} s` : "Pedir outro código"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <form action={requestAction} className="relative space-y-6 overflow-hidden rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6 md:p-8" noValidate>
      <TextField autoComplete="email" defaultValue={email} icon="mail" id="email" label="E-mail" name="email" placeholder="maria@empresa.com" type="email" />

      {burned && change.message ? (
        <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error" role="alert">
          {change.message}
        </p>
      ) : null}
      {request.status === "error" && request.message ? (
        <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error" role="alert">
          {request.message}
        </p>
      ) : null}

      <TurnstileWidget action="password_reset" resetSignal={request} />

      <div className="pt-4">
        <SubmitButton fullWidth pendingLabel="Enviando…">Enviar código</SubmitButton>
      </div>
      {request.status === "error" && request.waitSeconds ? (
        <button
          className="min-h-11 w-full font-label text-label-md text-primary transition-colors hover:text-primary-fixed-dim"
          data-testid="recovery-have-code"
          onClick={() => {
            setStep("code");
            setSeconds(request.waitSeconds ?? 0);
            setAckedChange(change);
          }}
          type="button"
        >
          Já recebi o código
        </button>
      ) : null}

      <div className="mt-6 text-center">
        <p className="font-body text-body-sm text-on-surface-variant">
          Lembrou sua senha?{" "}
          <Link className="font-medium text-primary transition-colors hover:text-primary-fixed-dim" href="/login">
            Entrar
          </Link>
        </p>
      </div>
    </form>
  );
}
