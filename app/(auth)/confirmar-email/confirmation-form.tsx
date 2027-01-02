"use client";
import { useActionState } from "react";
import Link from "next/link";
import { TextField } from "@/components/ui/text-field";
import { SubmitButton } from "@/components/ui/submit-button";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { finishPendingSignupAction, resendConfirmationAction } from "@/features/auth/actions";
import { initialResetPasswordRequestState, initialSignUpState } from "@/features/auth/schema";

export function ConfirmationForm({ confirmed, invalidLink }: { confirmed: boolean; invalidLink: boolean }) {
  const [resend, resendAction] = useActionState(resendConfirmationAction, initialResetPasswordRequestState);
  const [finish, finishAction] = useActionState(finishPendingSignupAction, initialSignUpState);
  return <div className="space-y-6 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6 md:p-8">
    {/* Link que falhou: o e-mail pode já estar confirmado (link usado antes, aberto em outro navegador). Entrar vem primeiro; reenviar é a segunda opção. Nada aqui afirma se o e-mail foi confirmado. */}
    {invalidLink ? <div role="alert" className="space-y-3">
      <p className="font-medium text-error">Não deu para confirmar com este link.</p>
      <p>Ele pode ter expirado ou já ter sido usado. Se você já abriu um link de confirmação antes, tente entrar na sua conta.</p>
      <Link href="/login" className="flex min-h-11 w-full items-center justify-center rounded-lg bg-primary-container px-4 py-3 font-body text-body-md font-medium text-on-primary-container hover:opacity-90" data-testid="confirmation-sign-in">Entrar</Link>
    </div> :
      <p>Abra o link enviado ao seu e-mail para confirmar a conta. O link funciona em qualquer navegador. O período de teste começa depois da confirmação.</p>}
    {confirmed ? <form action={finishAction} className="space-y-4">
      <p>Seu e-mail está confirmado. Você pode concluir o cadastro da loja.</p>
      {finish.message ? <p role="alert">{finish.message}</p> : null}
      <SubmitButton fullWidth pendingLabel="Concluindo cadastro…">Concluir cadastro</SubmitButton>
    </form> : null}
    {invalidLink ? <p className="font-body text-body-sm text-on-surface-variant">Não conseguiu entrar? Peça um novo link de confirmação.</p> : null}
    <form action={resendAction} className="space-y-4" noValidate>
      <TextField id="confirmation-email" name="email" label="E-mail" icon="mail" type="email" autoComplete="email" />
      <TurnstileWidget action="resend_confirmation" resetSignal={resend} />
      <SubmitButton fullWidth pendingLabel="Solicitando…">Reenviar confirmação</SubmitButton>
      {resend.message ? <p role={resend.status === "error" ? "alert" : "status"}>{resend.message}</p> : null}
    </form>
    <p className="font-body text-body-sm text-on-surface-variant">Se este e-mail já tiver conta, nenhum link novo chega: entre com sua senha.</p>
    <div className="flex flex-wrap gap-5 text-primary underline">{invalidLink ? null : <Link className="inline-flex min-h-11 items-center" href="/login">Entrar na conta</Link>}<Link className="inline-flex min-h-11 items-center" href="/cadastro">Finalizar cadastro da loja</Link></div>
  </div>;
}
