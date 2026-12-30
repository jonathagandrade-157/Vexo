"use client";

import { useActionState, useState } from "react";
import Link from "next/link";

import { TextField } from "@/components/ui/text-field";
import { SubmitButton } from "@/components/ui/submit-button";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { completeSignupAction, signUpAction } from "@/features/auth/actions";
import { initialSignUpState, type SignUpActionState } from "@/features/auth/schema";

/**
 * JON-222 visual 4 (item B) — cadastro do lojista em duas etapas:
 *   1. conta: e-mail, senha (mostrar/ocultar) e termos;
 *   2. loja: nome, loja, telefone e CPF/CNPJ.
 * O servidor confere tudo (termos, anti-robô, teste grátis por documento);
 * o navegador só evita uma ida ao servidor sem o aceite marcado. Num erro, o
 * que foi digitado continua no formulário: o servidor devolve os campos (nunca
 * a senha), e senha e aceite ficam no estado do componente.
 */

const FORM_CLASS =
  "relative space-y-6 overflow-hidden rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6 shadow-2xl md:p-8";

export function SignupSteps({ current }: { current: 1 | 2 }) {
  const steps = ["Conta", "Loja"] as const;
  return (
    <ol aria-label="Etapas do cadastro" className="mb-6 flex items-center gap-3" data-testid="signup-steps">
      {steps.map((label, index) => {
        const step = index + 1;
        const active = step === current;
        const done = step < current;
        return (
          <li aria-current={active ? "step" : undefined} className="flex items-center gap-2" key={label}>
            <span
              aria-hidden
              className={`flex h-7 w-7 items-center justify-center rounded-full font-label text-label-md ${
                active ? "bg-primary text-on-primary" : done ? "bg-primary/15 text-primary" : "border border-outline-variant text-on-surface-variant"
              }`}
            >
              {done ? <span className="material-symbols-outlined text-[16px]">check</span> : step}
            </span>
            <span className={`font-label text-label-md ${active ? "text-on-surface" : "text-on-surface-variant"}`}>
              <span className="sr-only">Etapa {step} de 2: </span>
              {label}
              {done ? <span className="sr-only"> (concluída)</span> : null}
            </span>
            {step < steps.length ? <span aria-hidden className="h-px w-8 bg-outline-variant" /> : null}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Não controlado de propósito: depois de cada action o React limpa o
 * formulário e devolve cada campo ao valor padrão; `defaultChecked` vem do eco
 * do servidor, então um aceite marcado continua marcado num erro.
 */
function TermsCheckbox({ defaultChecked, onChange, error }: { defaultChecked: boolean; onChange: () => void; error?: string }) {
  return (
    <div>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
        <input
          aria-describedby={error ? "acceptTerms-error" : undefined}
          aria-invalid={error ? true : undefined}
          className="mt-0.5 h-5 w-5 shrink-0 rounded border-surface-container-highest bg-surface-container-lowest text-primary focus:ring-1 focus:ring-primary"
          defaultChecked={defaultChecked}
          name="acceptTerms"
          onChange={onChange}
          type="checkbox"
        />
        <span className="font-body text-body-sm text-on-surface-variant">
          Li e aceito os{" "}
          <Link className="font-medium text-primary underline underline-offset-4" href="/termos">
            Termos de Uso
          </Link>{" "}
          e a{" "}
          <Link className="font-medium text-primary underline underline-offset-4" href="/privacidade">
            Política de Privacidade
          </Link>{" "}
          da Only Seller.
        </span>
      </label>
      {error ? (
        <p className="text-label-sm text-error" id="acceptTerms-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FormError({ state }: { state: SignUpActionState }) {
  return state.status === "error" && state.message ? (
    <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error" role="alert">
      {state.message}
    </p>
  ) : null;
}

const TERMS_REQUIRED = "É necessário aceitar os termos para continuar.";

const termsChecked = (form: HTMLFormElement) => (form.elements.namedItem("acceptTerms") as HTMLInputElement | null)?.checked ?? false;

/** Etapa 1 — a conta. */
export function AccountStepForm() {
  const [state, formAction] = useActionState(signUpAction, initialSignUpState);
  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [termsError, setTermsError] = useState<string | undefined>(undefined);

  return (
    <form
      action={formAction}
      className={FORM_CLASS}
      noValidate
      onSubmit={(event) => {
        if (!termsChecked(event.currentTarget)) {
          event.preventDefault();
          setTermsError(TERMS_REQUIRED);
        }
      }}
    >
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary-container/50 to-transparent" />
      <div className="space-y-4">
        <TextField
          autoComplete="email"
          defaultValue={state.values?.email}
          error={state.fieldErrors?.email}
          icon="mail"
          id="email"
          key={`email-${state.values?.email ?? ""}`}
          label="E-mail"
          name="email"
          placeholder="maria@empresa.com"
          type="email"
        />
        <div>
          <TextField
            autoComplete="new-password"
            error={state.fieldErrors?.password}
            icon="lock"
            id="password"
            label="Senha"
            name="password"
            onChange={setPassword}
            placeholder="Pelo menos 8 caracteres"
            rightSlot={
              <button
                aria-controls="password"
                aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                aria-pressed={showPassword}
                className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg text-on-surface-variant transition-colors hover:text-primary"
                onClick={() => setShowPassword((v) => !v)}
                type="button"
              >
                <span aria-hidden className="material-symbols-outlined text-[20px]">
                  {showPassword ? "visibility_off" : "visibility"}
                </span>
              </button>
            }
            type={showPassword ? "text" : "password"}
            value={password}
          />
          {state.fieldErrors?.password ? null : (
            <p className="mt-1.5 font-body text-body-sm text-on-surface-variant" id="password-hint">
              Use pelo menos 8 caracteres.
            </p>
          )}
        </div>
        <TermsCheckbox
          defaultChecked={state.values?.acceptTerms === "on"}
          error={termsError ?? state.fieldErrors?.acceptTerms}
          onChange={() => setTermsError(undefined)}
        />
      </div>

      <FormError state={state} />
      <TurnstileWidget action="sign_up" resetSignal={state} />

      <div className="pt-2">
        <SubmitButton fullWidth pendingLabel="Criando sua conta…">Continuar</SubmitButton>
      </div>
    </form>
  );
}

/**
 * Etapa 2 — a loja. `askTerms` quando não há prova do aceite da etapa 1 para
 * esta conta (retomada em outro navegador); `pendingConfirmation` quando a
 * conta ainda vai confirmar o e-mail (o link conclui o cadastro).
 */
export function StoreStepForm({ askTerms, pendingConfirmation }: { askTerms: boolean; pendingConfirmation: boolean }) {
  const [state, formAction] = useActionState(completeSignupAction, initialSignUpState);
  const [termsError, setTermsError] = useState<string | undefined>(undefined);
  const values = state.values ?? {};
  // Recria os campos com o que foi digitado quando o servidor devolve um erro.
  const echo = (name: "storeName" | "fullName" | "phone" | "document") => ({ defaultValue: values[name] });

  return (
    <form
      action={formAction}
      className={FORM_CLASS}
      noValidate
      onSubmit={(event) => {
        if (askTerms && !termsChecked(event.currentTarget)) {
          event.preventDefault();
          setTermsError(TERMS_REQUIRED);
        }
      }}
    >
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary-container/50 to-transparent" />
      <div className="space-y-4" key={JSON.stringify(values)}>
        <TextField
          autoComplete="name"
          error={state.fieldErrors?.fullName}
          icon="person"
          id="fullName"
          label="Nome completo"
          name="fullName"
          placeholder="Maria Silva"
          {...echo("fullName")}
        />
        <TextField
          autoComplete="organization"
          error={state.fieldErrors?.storeName}
          icon="storefront"
          id="storeName"
          label="Nome da loja"
          name="storeName"
          placeholder="Ateliê da Maria"
          {...echo("storeName")}
        />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <TextField
            autoComplete="tel"
            error={state.fieldErrors?.phone}
            icon="call"
            id="phone"
            label="Telefone"
            name="phone"
            placeholder="(00) 00000-0000"
            type="tel"
            {...echo("phone")}
          />
          <TextField
            error={state.fieldErrors?.document}
            icon="badge"
            id="document"
            label="CPF / CNPJ"
            name="document"
            placeholder="000.000.000-00"
            {...echo("document")}
          />
        </div>
        {askTerms ? (
          <TermsCheckbox
            defaultChecked={values.acceptTerms === "on"}
            error={termsError ?? state.fieldErrors?.acceptTerms}
            onChange={() => setTermsError(undefined)}
          />
        ) : null}
      </div>

      <FormError state={state} />

      <div className="pt-2">
        <SubmitButton fullWidth pendingLabel="Criando sua loja…">Começar teste grátis</SubmitButton>
      </div>

      <div className="mt-6 space-y-3 border-t border-surface-container-highest pt-4 text-center">
        <p className="flex items-center justify-center gap-2 font-label text-label-sm text-on-surface-variant">
          <span aria-hidden className="material-symbols-outlined text-[14px]">info</span>
          O CPF/CNPJ identifica sua conta e controla o período de teste: um por documento.
        </p>
        {pendingConfirmation ? (
          <p className="font-body text-body-sm text-on-surface-variant">
            Digitou o e-mail errado?{" "}
            <Link className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4" href="/cadastro?nova=1">
              Usar outro e-mail
            </Link>
          </p>
        ) : null}
      </div>
    </form>
  );
}

export function SignInLink() {
  return (
    <div className="mt-8 text-center">
      <p className="font-body text-body-sm text-on-surface-variant">
        Já tem uma conta?{" "}
        <Link className="inline-flex min-h-11 items-center font-medium text-primary transition-colors hover:text-primary-fixed-dim" href="/login">
          Entrar
        </Link>
      </p>
    </div>
  );
}
