"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  connectErpAction,
  importErpCatalogAction,
  readErpBalancesAction,
  reprocessErpRecordAction,
  rotateErpSecretAction,
  syncErpNowAction,
  updateErpConnectionAction,
} from "@/features/erp/erp-connector-actions";

const input = "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-60";
const secondary = "rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60";

type Msg = { kind: "error" | "success"; text: string } | null;

function Message({ value, testId }: { value: Msg; testId: string }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid={testId} role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

function SecretOnce({ secret, callbackUrl, onDone }: { secret: string; callbackUrl: string; onDone?: () => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-primary/40 bg-surface p-3" data-testid="erp-secret-box">
      <p className="font-label text-label-md text-on-surface">Segredo do callback — copie agora, ele não aparece de novo</p>
      <code className="break-all font-mono text-body-sm text-on-surface" data-testid="erp-secret">
        {secret}
      </code>
      <p className="break-all font-body text-body-sm text-on-surface-variant">
        URL: <code data-testid="erp-callback-url">{callbackUrl}</code>
      </p>
      <p className="font-body text-body-sm text-on-surface-variant">Guarde no cofre do ERP/integrador. Nunca cole em chat, e-mail ou planilha.</p>
      {onDone ? (
        <button className={`${primary} w-fit`} data-testid="erp-secret-done" onClick={onDone} type="button">
          Já guardei o segredo
        </button>
      ) : null}
    </div>
  );
}

export function ConnectErpForm({ callbackBase }: { callbackBase: string }) {
  const router = useRouter();
  const [candidate, setCandidate] = useState("");
  const [credentialRef, setCredentialRef] = useState("");
  const [message, setMessage] = useState<Msg>(null);
  const [secret, setSecret] = useState<{ secret: string; url: string } | null>(null);
  const [pending, start] = useTransition();
  // Sem atualizar a página antes da confirmação: o segredo some ao recarregar.
  if (secret) return <SecretOnce callbackUrl={secret.url} onDone={() => router.refresh()} secret={secret.secret} />;
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await connectErpAction(candidate, credentialRef);
          if (r.ok) setSecret({ secret: r.data.secret, url: `${callbackBase}/${r.data.connectionId}` });
          else setMessage({ kind: "error", text: r.error });
        });
      }}
    >
      <label className="flex min-w-0 flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">ERP do piloto (anotação)</span>
        <input className={input} data-testid="erp-candidate" maxLength={60} onChange={(e) => setCandidate(e.target.value)} placeholder="Ex.: Omie, Bling, Tiny" value={candidate} />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">Referência da credencial no cofre</span>
        <input className={input} maxLength={120} onChange={(e) => setCredentialRef(e.target.value)} placeholder="vault:erp/minha-loja" value={credentialRef} />
      </label>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <button className={`${primary} w-fit`} data-testid="erp-connect" disabled={pending} type="submit">
          Conectar ERP simulado
        </button>
        <Message testId="erp-connect-message" value={message} />
      </div>
    </form>
  );
}

export function ConnectionSettings({
  initial,
  callbackUrl,
}: {
  initial: { status: string; simulateUnavailable: boolean; simulateLostResponse: boolean; candidate: string; credentialRef: string };
  callbackUrl: string;
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [message, setMessage] = useState<Msg>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-3">
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await updateErpConnectionAction(values);
            setMessage(r.ok ? { kind: "success", text: "Conexão atualizada." } : { kind: "error", text: r.error });
            if (r.ok) router.refresh();
          });
        }}
      >
        <label className="flex min-w-0 flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">ERP do piloto (anotação)</span>
          <input className={input} maxLength={60} onChange={(e) => setValues((v) => ({ ...v, candidate: e.target.value }))} value={values.candidate} />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Referência da credencial no cofre</span>
          <input className={input} maxLength={120} onChange={(e) => setValues((v) => ({ ...v, credentialRef: e.target.value }))} value={values.credentialRef} />
        </label>
        <label className="flex items-center gap-2 font-body text-body-md text-on-surface">
          <input checked={values.status === "active"} onChange={(e) => setValues((v) => ({ ...v, status: e.target.checked ? "active" : "paused" }))} type="checkbox" />
          Conexão ativa
        </label>
        <fieldset className="flex flex-col gap-2 rounded-lg border border-outline-variant/30 p-3 sm:col-span-2">
          <legend className="px-1 font-label text-label-md text-on-surface">Simulação (testes do conector)</legend>
          <label className="flex items-center gap-2 font-body text-body-md text-on-surface">
            <input
              checked={values.simulateUnavailable}
              data-testid="erp-simulate-unavailable"
              onChange={(e) => setValues((v) => ({ ...v, simulateUnavailable: e.target.checked }))}
              type="checkbox"
            />
            ERP indisponível
          </label>
          <label className="flex items-center gap-2 font-body text-body-md text-on-surface">
            <input
              checked={values.simulateLostResponse}
              data-testid="erp-simulate-lost"
              onChange={(e) => setValues((v) => ({ ...v, simulateLostResponse: e.target.checked }))}
              type="checkbox"
            />
            ERP recebe, mas a resposta se perde
          </label>
        </fieldset>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <button className={primary} data-testid="erp-connection-save" disabled={pending} type="submit">
            Salvar conexão
          </button>
          <button
            className={secondary}
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await rotateErpSecretAction();
                if (r.ok) setSecret(r.data.secret);
                else setMessage({ kind: "error", text: r.error });
              })
            }
            type="button"
          >
            Gerar novo segredo do callback
          </button>
        </div>
      </form>
      <Message testId="erp-connection-message" value={message} />
      {secret ? <SecretOnce callbackUrl={callbackUrl} secret={secret} /> : null}
    </div>
  );
}

export function SyncButtons() {
  const router = useRouter();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: true; data: string } | { ok: false; error: string }>) =>
    start(async () => {
      const r = await fn();
      setMessage(r.ok ? { kind: "success", text: r.data } : { kind: "error", text: r.error });
      router.refresh();
    });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <button className={primary} data-testid="erp-import" disabled={pending} onClick={() => run(importErpCatalogAction)} type="button">
          Importar catálogo
        </button>
        <button className={secondary} data-testid="erp-sync" disabled={pending} onClick={() => run(syncErpNowAction)} type="button">
          Sincronizar agora
        </button>
        <button className={secondary} data-testid="erp-balances" disabled={pending} onClick={() => run(readErpBalancesAction)} type="button">
          Ler saldo oficial
        </button>
      </div>
      <Message testId="erp-sync-message" value={message} />
    </div>
  );
}

export function ReprocessButton({ recordId, testId }: { recordId: string; testId: string }) {
  const router = useRouter();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col items-start gap-1">
      <button
        className={secondary}
        data-testid={testId}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await reprocessErpRecordAction(recordId);
            setMessage(r.ok ? { kind: "success", text: r.data } : { kind: "error", text: r.error });
            router.refresh();
          })
        }
        type="button"
      >
        {pending ? "Reprocessando…" : "Reprocessar"}
      </button>
      <Message testId={`${testId}-message`} value={message} />
    </div>
  );
}
