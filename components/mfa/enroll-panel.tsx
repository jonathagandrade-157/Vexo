"use client";

import { useState, useTransition } from "react";

import { TextField } from "@/components/ui/text-field";
import { Button, buttonClassName } from "@/components/ui/button";
import { confirmEnrollAction, startEnrollAction, type EnrollStart } from "@/features/mfa/actions";

const ALERT = "rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error";
const CARD = "space-y-5 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6";

export function RecoveryCodesList({ codes }: { codes: string[] }) {
  return (
    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="mfa-recovery-codes">
      {codes.map((code) => (
        <li className="rounded-lg border border-line bg-panel px-3 py-2 font-mono text-body-md tracking-wider text-fg" key={code}>
          {code}
        </li>
      ))}
    </ul>
  );
}

/**
 * K2 — ativar o 2FA: (1) gerar o segredo, (2) ler o QR ou digitar a chave no aplicativo e confirmar com o primeiro
 * código, (3) ver os 10 códigos de recuperação UMA vez. O fator só vale depois do passo 2; sem os códigos gravados a
 * ativação é desfeita no servidor.
 */
export function EnrollPanel({ continueHref, continueLabel }: { continueHref: string; continueLabel: string }) {
  const [pending, startTransition] = useTransition();
  const [started, setStarted] = useState<Extract<EnrollStart, { status: "ok" }> | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");

  function start() {
    setError(null);
    startTransition(async () => {
      const result = await startEnrollAction();
      if (result.status === "error") setError(result.message);
      else setStarted(result);
    });
  }

  function confirm() {
    if (!started) return;
    setError(null);
    startTransition(async () => {
      const result = await confirmEnrollAction(started.factorId, code);
      if (result.status === "error") setError(result.message);
      else setCodes(result.recoveryCodes);
    });
  }

  if (codes) {
    return (
      <div className={CARD} data-testid="mfa-enroll-done">
        <h2 className="font-headline text-headline-sm text-on-surface">Guarde seus códigos de recuperação</h2>
        <p className="font-body text-body-sm text-on-surface-variant">
          Se perder o celular, cada código entra uma vez. Eles não aparecem de novo: copie para um gerenciador de senhas ou imprima.
        </p>
        <RecoveryCodesList codes={codes} />
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void navigator.clipboard?.writeText(codes.join("\n"))} type="button" variant="secondary">
            Copiar códigos
          </Button>
        </div>
        <label className="flex min-h-11 items-center gap-3 font-body text-body-sm text-on-surface">
          <input checked={saved} className="size-5 accent-[var(--accent)]" data-testid="mfa-codes-saved" onChange={(event) => setSaved(event.target.checked)} type="checkbox" />
          Guardei os códigos em um lugar seguro
        </label>
        {/* Link comum (recarga de verdade) ao concluir: o servidor re-renderizou a página durante a ativação. */}
        {saved ? (
          <a className={buttonClassName()} data-testid="mfa-enroll-continue" href={continueHref}>
            {continueLabel}
          </a>
        ) : null}
      </div>
    );
  }

  if (!started) {
    return (
      <div className={CARD}>
        <p className="font-body text-body-sm text-on-surface-variant">
          Você vai precisar de um aplicativo autenticador no celular (Google Authenticator, Microsoft Authenticator, 1Password, Authy…).
        </p>
        {error ? (
          <p className={ALERT} role="alert">
            {error}
          </p>
        ) : null}
        <Button data-testid="mfa-enroll-start" disabled={pending} onClick={start} type="button">
          {pending ? "Preparando…" : "Ativar verificação em duas etapas"}
        </Button>
      </div>
    );
  }

  return (
    <div className={CARD} data-testid="mfa-enroll-step-2">
      <ol className="list-decimal space-y-2 pl-5 font-body text-body-sm text-on-surface-variant">
        <li>Abra o aplicativo autenticador e adicione uma conta lendo o QR code.</li>
        <li>Sem câmera? Digite esta chave no aplicativo.</li>
        <li>Digite abaixo o código de 6 números que o aplicativo mostrar.</li>
      </ol>
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
        <svg aria-label="QR code para o aplicativo autenticador" className="size-44 shrink-0 rounded-lg bg-white p-2" role="img" shapeRendering="crispEdges" viewBox={`-1 -1 ${started.qr.size + 2} ${started.qr.size + 2}`}>
          <rect fill="#fff" height={started.qr.size + 2} width={started.qr.size + 2} x="-1" y="-1" />
          <path d={started.qr.path} fill="#000" />
        </svg>
        <div className="min-w-0">
          <p className="font-label text-label-sm text-on-surface-variant">Chave manual</p>
          <code className="block break-all rounded-lg border border-line bg-panel px-3 py-2 font-mono text-body-sm text-fg" data-testid="mfa-secret">
            {started.secret}
          </code>
        </div>
      </div>
      <TextField autoComplete="one-time-code" icon="lock" id="enroll-code" inputMode="numeric" label="Código do aplicativo" maxLength={7} name="code" onChange={setCode} placeholder="000000" value={code} />
      {error ? (
        <p className={ALERT} data-testid="mfa-enroll-error" role="alert">
          {error}
        </p>
      ) : null}
      <Button data-testid="mfa-enroll-confirm" disabled={pending} onClick={confirm} type="button">
        {pending ? "Conferindo…" : "Confirmar e ativar"}
      </Button>
    </div>
  );
}
