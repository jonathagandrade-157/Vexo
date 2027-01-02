"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { createTitleAction, importStatementAction, reprocessImportAction, resolveDifferenceAction, reverseSettlementAction, settleTitleAction } from "@/features/finance/finance-actions";
import { formatCents, METHOD_LABELS } from "@/features/finance/finance-schema";
import { brasiliaDateISO } from "@/lib/date/brasilia";

const input = "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-60";
const secondary = "rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60";

type Msg = { kind: "error" | "success"; text: string } | null;

function Message({ value }: { value: Msg }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid="finance-message" role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

function newKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function useOperationKey() {
  const ref = useRef<string | null>(null);
  return { get: () => (ref.current ??= newKey()), reset: () => void (ref.current = null) };
}

function today() {
  return brasiliaDateISO();
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="font-label text-label-md text-on-surface">{label}</span>
      {children}
    </label>
  );
}

export function NewTitleForm() {
  const router = useRouter();
  const key = useOperationKey();
  const empty = { direction: "payable", counterparty: "", description: "", firstDue: today(), amount: "", installments: "1" };
  const [values, setValues] = useState(empty);
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const set = (k: keyof typeof empty, v: string) => setValues((s) => ({ ...s, [k]: v }));
  return (
    <form
      className="grid gap-3 sm:grid-cols-3"
      data-testid="title-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await createTitleAction(key.get(), values);
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          key.reset();
          setValues(empty);
          setMessage({ kind: "success", text: "Lançamento criado." });
          router.refresh();
        });
      }}
    >
      <Field label="Tipo">
        <select className={input} data-testid="title-direction" onChange={(e) => set("direction", e.target.value)} value={values.direction}>
          <option value="payable">A pagar</option>
          <option value="receivable">A receber</option>
        </select>
      </Field>
      <Field label="Descrição">
        <input className={input} data-testid="title-description" onChange={(e) => set("description", e.target.value)} placeholder="Aluguel da loja" value={values.description} />
      </Field>
      <Field label="Fornecedor ou cliente (opcional)">
        <input className={input} data-testid="title-counterparty" onChange={(e) => set("counterparty", e.target.value)} value={values.counterparty} />
      </Field>
      <Field label="Valor total">
        <input className={input} data-testid="title-amount" inputMode="decimal" onChange={(e) => set("amount", e.target.value)} placeholder="1.500,00" value={values.amount} />
      </Field>
      <Field label="Primeiro vencimento">
        <input className={input} data-testid="title-due" onChange={(e) => set("firstDue", e.target.value)} type="date" value={values.firstDue} />
      </Field>
      <Field label="Parcelas mensais">
        <input className={input} data-testid="title-installments" inputMode="numeric" onChange={(e) => set("installments", e.target.value)} value={values.installments} />
      </Field>
      <div className="flex flex-col gap-2 sm:col-span-3">
        <Message value={message} />
        <button className={`${primary} w-fit`} data-testid="title-save" disabled={pending} type="submit">
          {pending ? "Salvando…" : "Criar lançamento"}
        </button>
      </div>
    </form>
  );
}

export function SettleTitleForm({ titleId, openCents, direction }: { titleId: string; openCents: number; direction: "payable" | "receivable" }) {
  const router = useRouter();
  const key = useOperationKey();
  const initial = () => ({ amount: (openCents / 100).toFixed(2).replace(".", ","), settledOn: today(), method: "pix", note: "" });
  const [values, setValues] = useState(initial);
  const [seen, setSeen] = useState(openCents);
  if (seen !== openCents) {
    setSeen(openCents);
    setValues(initial());
  }
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="grid gap-3 sm:grid-cols-4"
      data-testid="settle-title-form"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await settleTitleAction(key.get(), titleId, values);
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          key.reset();
          setMessage({ kind: "success", text: direction === "payable" ? "Pagamento registrado." : "Recebimento registrado." });
          router.refresh();
        });
      }}
    >
      <Field label={`Valor (em aberto ${formatCents(openCents)})`}>
        <input className={input} data-testid="settle-amount" inputMode="decimal" onChange={(e) => setValues((v) => ({ ...v, amount: e.target.value }))} value={values.amount} />
      </Field>
      <Field label="Data">
        <input className={input} data-testid="settle-date" onChange={(e) => setValues((v) => ({ ...v, settledOn: e.target.value }))} type="date" value={values.settledOn} />
      </Field>
      <Field label="Forma">
        <select className={input} data-testid="settle-method" onChange={(e) => setValues((v) => ({ ...v, method: e.target.value }))} value={values.method}>
          {["pix", "bank_transfer", "boleto", "cash", "card", "other"].map((m) => (
            <option key={m} value={m}>
              {METHOD_LABELS[m]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Observação">
        <input className={input} data-testid="settle-note" onChange={(e) => setValues((v) => ({ ...v, note: e.target.value }))} value={values.note} />
      </Field>
      <div className="flex flex-col gap-2 sm:col-span-4">
        <Message value={message} />
        <button className={`${primary} w-fit`} data-testid="settle-save" disabled={pending} type="submit">
          {pending ? "Registrando…" : direction === "payable" ? "Registrar pagamento" : "Registrar recebimento"}
        </button>
      </div>
    </form>
  );
}

export function ReverseSettlement({ settlementId }: { settlementId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  if (!open) {
    return (
      <button className={secondary} data-testid="reverse-open" onClick={() => setOpen(true)} type="button">
        Estornar
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <input aria-label="Motivo do estorno" className={input} data-testid="reverse-reason" onChange={(e) => setReason(e.target.value)} placeholder="Motivo" value={reason} />
      <button
        className={secondary}
        data-testid="reverse-confirm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await reverseSettlementAction(settlementId, reason);
            if (!r.ok) return setMessage({ kind: "error", text: r.error });
            setOpen(false);
            router.refresh();
          })
        }
        type="button"
      >
        Confirmar estorno
      </button>
      <Message value={message} />
    </span>
  );
}

export function ImportStatementForm() {
  const router = useRouter();
  const [kind, setKind] = useState<"bank" | "payout">("payout");
  const [file, setFile] = useState<File | null>(null);
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="import-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!file) return setMessage({ kind: "error", text: "Escolha o arquivo." });
        if (file.size > 2_000_000) return setMessage({ kind: "error", text: "Arquivo grande demais (até 2 MB)." });
        start(async () => {
          const text = await file.text();
          const r = await importStatementAction(kind, file.name, text);
          if (!r.ok) return setMessage({ kind: "error", text: r.error });
          const parts = Object.entries(r.data.result).map(([k, v]) => `${v} ${k === "matched" ? "conciliada(s)" : k === "difference" ? "com diferença" : "sem par"}`);
          setMessage({ kind: "success", text: r.data.duplicate ? "Este arquivo já tinha sido importado. Nada foi duplicado." : `Importado: ${parts.join(", ")}.` });
          setFile(null);
          if (fileRef.current) fileRef.current.value = "";
          router.refresh();
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Tipo de arquivo">
          <select className={input} data-testid="import-kind" onChange={(e) => setKind(e.target.value as "bank" | "payout")} value={kind}>
            <option value="payout">Repasse do marketplace</option>
            <option value="bank">Extrato bancário identificado</option>
          </select>
        </Field>
        <Field label="Arquivo CSV">
          <input accept=".csv,text/csv,text/plain" className={input} data-testid="import-file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} ref={fileRef} type="file" />
        </Field>
      </div>
      <p className="font-body text-body-sm text-on-surface-variant">
        {kind === "payout"
          ? "Colunas: data;pedido;lote;bruto;taxa;frete;ajuste;líquido. O pedido é o número no marketplace."
          : "Colunas: data;descrição;referência;valor (negativo para saídas). A referência é o código FIN- do título ou o número da venda/pedido."}
      </p>
      <Message value={message} />
      <button className={`${primary} w-fit`} data-testid="import-submit" disabled={pending} type="submit">
        {pending ? "Importando…" : "Importar e conciliar"}
      </button>
    </form>
  );
}

export function ReprocessImport({ importId }: { importId: string }) {
  const router = useRouter();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button
        className={secondary}
        data-testid="reprocess"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await reprocessImportAction(importId);
            if (!r.ok) return setMessage({ kind: "error", text: r.error });
            const matched = (r.data.result.matched ?? 0) + (r.data.result.difference ?? 0);
            setMessage({ kind: "success", text: matched > 0 ? `${matched} linha(s) conciliada(s) agora.` : "Nenhuma linha nova encontrou par." });
            router.refresh();
          })
        }
        type="button"
      >
        Reprocessar linhas sem par
      </button>
      <Message value={message} />
    </span>
  );
}

export function ResolveDifference({ lineId, suggestion }: { lineId: string; suggestion: "fee" | "shipping" | "adjustment" }) {
  const router = useRouter();
  const [resolution, setResolution] = useState<string>(suggestion);
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <span className="flex flex-wrap items-center gap-2" data-testid="resolve-difference">
      <select aria-label="Classificar diferença" className={input} data-testid="resolve-kind" onChange={(e) => setResolution(e.target.value)} value={resolution}>
        <option value="fee">Taxa</option>
        <option value="shipping">Frete</option>
        <option value="adjustment">Ajuste</option>
        <option value="reopened">Reabrir para cobrança</option>
      </select>
      <input aria-label="Observação" className={input} onChange={(e) => setNote(e.target.value)} placeholder="Observação" value={note} />
      <button
        className={secondary}
        data-testid="resolve-save"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await resolveDifferenceAction(lineId, resolution, note);
            if (!r.ok) return setMessage({ kind: "error", text: r.error });
            router.refresh();
          })
        }
        type="button"
      >
        Revisar
      </button>
      <Message value={message} />
    </span>
  );
}
