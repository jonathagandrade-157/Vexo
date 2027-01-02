"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  cancelDocumentAction,
  correctDocumentAction,
  grantAccountantAction,
  prepareDocumentAction,
  queryDocumentAction,
  revokeAccountantAction,
  saveFiscalSettingsAction,
  sendDocumentAction,
} from "@/features/fiscal/fiscal-actions";
import { isValidTaxDocument, onlyDigits } from "@/features/fiscal/fiscal-schema";
import { formatBrasilia } from "@/lib/date/brasilia";

const input = "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-60";
const secondary = "rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60";

type Msg = { kind: "error" | "success"; text: string } | null;

function Message({ value, testId = "fiscal-message" }: { value: Msg; testId?: string }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid={testId} role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="font-label text-label-md text-on-surface">{label}</span>
      {children}
      {hint ? <span className="font-body text-body-sm text-on-surface-variant">{hint}</span> : null}
    </label>
  );
}

function documentHint(value: string) {
  const d = onlyDigits(value);
  if (!d) return undefined;
  if (d.length !== 11 && d.length !== 14) return "CPF tem 11 dígitos; CNPJ, 14.";
  return isValidTaxDocument(d) ? undefined : "Dígitos verificadores não conferem — o emissor vai rejeitar.";
}

export function FiscalSettingsForm({
  initial,
}: {
  initial: { uf: string; operation: string; providerCandidate: string; credentialRef: string; decisionStatus: string; decisionNote: string; simulateLostResponse: boolean };
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof typeof initial>(k: K, v: (typeof initial)[K]) => setValues((s) => ({ ...s, [k]: v }));
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      data-testid="fiscal-settings"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveFiscalSettingsAction(values);
          setMessage(r.ok ? { kind: "success", text: "Configuração salva." } : { kind: "error", text: r.error });
          if (r.ok) router.refresh();
        });
      }}
    >
      <Field label="UF do piloto">
        <input className={input} data-testid="fiscal-uf" maxLength={2} onChange={(e) => set("uf", e.target.value.toUpperCase())} placeholder="SP" value={values.uf} />
      </Field>
      <Field label="Operação">
        <input className={input} onChange={(e) => set("operation", e.target.value)} placeholder="Venda ao consumidor final" value={values.operation} />
      </Field>
      <Field label="Emissor em avaliação" hint="Só anotação. Integrar um emissor real exige a decisão fiscal e uma nova versão.">
        <input className={input} onChange={(e) => set("providerCandidate", e.target.value)} value={values.providerCandidate} />
      </Field>
      <Field label="Referência da credencial no cofre" hint="Só o nome (ex.: vault:fiscal/minha-loja/a1). Nunca cole certificado, senha ou CSC.">
        <input autoComplete="off" className={input} data-testid="fiscal-credential" onChange={(e) => set("credentialRef", e.target.value)} value={values.credentialRef} />
      </Field>
      <Field label="Decisão fiscal">
        <select className={input} onChange={(e) => set("decisionStatus", e.target.value)} value={values.decisionStatus}>
          <option value="pending">Pendente com o responsável fiscal</option>
          <option value="confirmed">Confirmada pelo responsável fiscal</option>
        </select>
      </Field>
      <Field label="Observação da decisão">
        <input className={input} onChange={(e) => set("decisionNote", e.target.value)} value={values.decisionNote} />
      </Field>
      <label className="flex items-center gap-2 sm:col-span-2">
        <input checked={values.simulateLostResponse} data-testid="fiscal-simulate-lost" onChange={(e) => set("simulateLostResponse", e.target.checked)} type="checkbox" />
        <span className="font-body text-body-sm text-on-surface">Simular perda da resposta no próximo envio (só no ambiente simulado)</span>
      </label>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Message value={message} testId="fiscal-settings-message" />
        <button className={`${primary} w-fit`} data-testid="fiscal-settings-save" disabled={pending} type="submit">
          {pending ? "Salvando…" : "Salvar configuração"}
        </button>
      </div>
    </form>
  );
}

export function PrepareDocumentForm() {
  const router = useRouter();
  const [values, setValues] = useState({ sourceType: "pos_sale", reference: "", recipientDocument: "", recipientName: "" });
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const hint = documentHint(values.recipientDocument);
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      data-testid="fiscal-prepare"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await prepareDocumentAction(values);
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          router.push(`/painel/fiscal/${r.data.id}`);
        });
      }}
    >
      <Field label="Origem">
        <select className={input} data-testid="fiscal-source" onChange={(e) => setValues((v) => ({ ...v, sourceType: e.target.value }))} value={values.sourceType}>
          <option value="pos_sale">Venda no balcão → NFC-e</option>
          <option value="site_order">Pedido do site (pago) → NF-e</option>
          <option value="after_sales">Devolução (protocolo AT-) → NF-e de devolução</option>
        </select>
      </Field>
      <Field label="Número da venda, do pedido ou protocolo">
        <input className={input} data-testid="fiscal-reference" onChange={(e) => setValues((v) => ({ ...v, reference: e.target.value }))} value={values.reference} />
      </Field>
      <Field hint={hint ?? (values.sourceType === "pos_sale" ? "Opcional na NFC-e." : "Obrigatório na NF-e.")} label="CPF/CNPJ do destinatário">
        <input className={input} data-testid="fiscal-recipient" inputMode="numeric" onChange={(e) => setValues((v) => ({ ...v, recipientDocument: e.target.value }))} value={values.recipientDocument} />
      </Field>
      <Field label="Nome do destinatário (opcional)">
        <input className={input} onChange={(e) => setValues((v) => ({ ...v, recipientName: e.target.value }))} value={values.recipientName} />
      </Field>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Message value={message} />
        <button className={`${primary} w-fit`} data-testid="fiscal-prepare-submit" disabled={pending} type="submit">
          {pending ? "Preparando…" : "Preparar documento"}
        </button>
      </div>
    </form>
  );
}

export function DocumentActions({ id, status }: { id: string; status: string }) {
  const router = useRouter();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const [reason, setReason] = useState("");
  const [recipient, setRecipient] = useState({ document: "", name: "" });
  const run = (fn: () => Promise<{ ok: true; data?: { message: string } | undefined } | { ok: false; error: string }>, success?: string) =>
    start(async () => {
      const r = await fn();
      setMessage(r.ok ? { kind: "success", text: r.data?.message ?? success ?? "Feito." } : { kind: "error", text: r.error });
      router.refresh();
    });
  const hint = documentHint(recipient.document);
  return (
    <div className="flex flex-col gap-3" data-testid="fiscal-actions">
      {status === "draft" ? (
        <button className={`${primary} w-fit`} data-testid="fiscal-send" disabled={pending} onClick={() => run(() => sendDocumentAction(id))} type="button">
          {pending ? "Enviando…" : "Enviar ao emissor"}
        </button>
      ) : null}
      {status === "sending" ? (
        <div className="flex flex-col gap-2">
          <p className="font-body text-body-sm text-on-surface-variant">
            O último envio ficou sem resposta. O emissor pode ter autorizado: reconsulte pela chave antes de qualquer reenvio.
          </p>
          <button className={`${primary} w-fit`} data-testid="fiscal-query" disabled={pending} onClick={() => run(() => queryDocumentAction(id))} type="button">
            {pending ? "Reconsultando…" : "Reconsultar no emissor"}
          </button>
        </div>
      ) : null}
      {status === "rejected" ? (
        <div className="grid gap-2 sm:grid-cols-3">
          <Field hint={hint} label="CPF/CNPJ corrigido">
            <input className={input} data-testid="fiscal-correct-document" inputMode="numeric" onChange={(e) => setRecipient((r) => ({ ...r, document: e.target.value }))} value={recipient.document} />
          </Field>
          <Field label="Nome">
            <input className={input} onChange={(e) => setRecipient((r) => ({ ...r, name: e.target.value }))} value={recipient.name} />
          </Field>
          <button
            className={`${secondary} self-end`}
            data-testid="fiscal-correct"
            disabled={pending}
            onClick={() => run(() => correctDocumentAction(id, recipient.document, recipient.name), "Corrigido. Envie de novo: o número continua o mesmo.")}
            type="button"
          >
            Corrigir destinatário
          </button>
        </div>
      ) : null}
      {status === "authorized" ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="Justificativa do cancelamento (15 a 255 caracteres)">
            <input className={`${input} sm:w-96`} data-testid="fiscal-cancel-reason" onChange={(e) => setReason(e.target.value)} value={reason} />
          </Field>
          <button className={secondary} data-testid="fiscal-cancel" disabled={pending} onClick={() => run(() => cancelDocumentAction(id, reason), "Cancelado.")} type="button">
            Cancelar documento
          </button>
        </div>
      ) : null}
      <Message value={message} />
    </div>
  );
}

export function AccountantAccess({ grants }: { grants: Array<{ id: string; email: string; expires_at: string }> }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [days, setDays] = useState("90");
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-3" data-testid="accountant-access">
      <div className="grid gap-2 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
        <Field label="E-mail do contador (já cadastrado no VEXO)">
          <input autoComplete="off" className={input} data-testid="accountant-email" onChange={(e) => setEmail(e.target.value)} type="email" value={email} />
        </Field>
        <Field label="Dias de acesso">
          <input className={input} inputMode="numeric" onChange={(e) => setDays(e.target.value)} value={days} />
        </Field>
        <button
          className={secondary}
          data-testid="accountant-grant"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await grantAccountantAction(email, Number(days));
              setMessage(r.ok ? { kind: "success", text: "Acesso concedido. O contador exporta em /contador." } : { kind: "error", text: r.error });
              if (r.ok) {
                setEmail("");
                router.refresh();
              }
            })
          }
          type="button"
        >
          Conceder
        </button>
      </div>
      <Message value={message} testId="accountant-message" />
      {grants.length > 0 ? (
        <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest">
          {grants.map((g) => (
            <li className="flex flex-wrap items-center justify-between gap-2 p-3 font-body text-body-sm" key={g.id}>
              <span>
                {g.email} · até {formatBrasilia(g.expires_at, "date")}
              </span>
              <button
                className={secondary}
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await revokeAccountantAction(g.id);
                    if (!r.ok) setMessage({ kind: "error", text: r.error });
                    router.refresh();
                  })
                }
                type="button"
              >
                Revogar
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
