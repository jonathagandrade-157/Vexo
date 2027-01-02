"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  assignPendingSerialsAction,
  configureSerialProductAction,
  diagnoseWarrantyAction,
  openWarrantyAction,
  registerSerialsAction,
  resolveWarrantyAction,
  restockSerialAction,
  returnToSupplierAction,
} from "@/features/serials/serials-actions";
import { WARRANTY_RESOLUTION_LABELS, WARRANTY_RESOLUTIONS } from "@/features/serials/serials-schema";

const input = "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const label = "font-label text-label-sm uppercase text-on-surface-variant";
const primary = "w-fit rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-60";
const secondary = "w-fit rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60";

type Msg = { kind: "error" | "success"; text: string } | null;
type R = { ok: true } | { ok: false; error: string };

function Message({ value, testId }: { value: Msg; testId: string }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid={testId} role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

function useAction() {
  const router = useRouter();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const run = <T extends R>(fn: () => Promise<T>, success: (r: T) => string, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setMessage({ kind: "error", text: r.error });
        return;
      }
      setMessage({ kind: "success", text: success(r) });
      after?.();
      router.refresh();
    });
  return { message, pending, run };
}

// ---------------------------------------------------------------------
// Configuração e entrada
// ---------------------------------------------------------------------

export function SerialProductForm({ productId, name, track, warrantyMonths }: { productId: string; name: string; track: boolean; warrantyMonths: number }) {
  const { message, pending, run } = useAction();
  const [enabled, setEnabled] = useState(track);
  const [months, setMonths] = useState(String(warrantyMonths));
  const id = `serial-product-${productId}`;
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      data-testid={id}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => configureSerialProductAction({ productId, track: enabled, warrantyMonths: months }), () => "Configuração salva.");
      }}
    >
      <label className="flex items-center gap-2 font-body text-body-md text-on-surface">
        <input checked={enabled} data-testid={`${id}-track`} onChange={(e) => setEnabled(e.target.checked)} type="checkbox" />
        Rastrear número de série de {name}
      </label>
      <label className="flex flex-col gap-1">
        <span className={label}>Garantia (meses)</span>
        <input className={`${input} w-28`} data-testid={`${id}-months`} inputMode="numeric" max={120} min={0} onChange={(e) => setMonths(e.target.value)} type="number" value={months} />
      </label>
      <button className={secondary} data-testid={`${id}-save`} disabled={pending} type="submit">
        Salvar
      </button>
      <Message testId={`${id}-message`} value={message} />
    </form>
  );
}

export function RegisterSerialsForm({ productId, variantId, label: itemLabel }: { productId: string; variantId: string | null; label: string }) {
  const { message, pending, run } = useAction();
  const [text, setText] = useState("");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const id = `serial-register-${variantId ?? productId}`;
  return (
    <form
      className="flex flex-col gap-2"
      data-testid={id}
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => registerSerialsAction({ idempotencyKey: key, productId, variantId, text }),
          (r) => `${r.ok ? r.data.registered : 0} número(s) de série registrado(s).`,
          () => {
            setText("");
            setKey(crypto.randomUUID());
          },
        );
      }}
    >
      <label className="flex flex-col gap-1">
        <span className={label}>Séries de {itemLabel} (uma por linha)</span>
        <textarea className={`${input} min-h-24 font-mono`} data-testid={`${id}-text`} onChange={(e) => setText(e.target.value)} placeholder={"SN0001\nSN0002"} value={text} />
      </label>
      <button className={primary} data-testid={`${id}-save`} disabled={pending || text.trim().length === 0} type="submit">
        Registrar séries
      </button>
      <Message testId={`${id}-message`} value={message} />
    </form>
  );
}

// ---------------------------------------------------------------------
// Vendas sem série
// ---------------------------------------------------------------------

export function AssignSerialsForm({ sourceType, sourceId, itemId, missing }: { sourceType: "pos_sale" | "site_order"; sourceId: string; itemId: string; missing: number }) {
  const { message, pending, run } = useAction();
  const [values, setValues] = useState<string[]>(Array.from({ length: missing }, () => ""));
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      data-testid={`serial-assign-${itemId}`}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => assignPendingSerialsAction({ sourceType, sourceId, itemId, serials: values }), (r) => `${r.ok ? r.data.assigned : 0} série(s) vinculada(s).`);
      }}
    >
      {values.map((v, i) => (
        <input
          aria-label={`Número de série ${i + 1}`}
          className={`${input} w-48`}
          data-testid="serial-assign-input"
          key={i}
          onChange={(e) => setValues((current) => current.map((x, j) => (j === i ? e.target.value : x)))}
          value={v}
        />
      ))}
      <button className={secondary} data-testid={`serial-assign-save-${itemId}`} disabled={pending || values.some((v) => v.trim().length < 3)} type="submit">
        Vincular
      </button>
      <Message testId={`serial-assign-message-${itemId}`} value={message} />
    </form>
  );
}

// ---------------------------------------------------------------------
// Unidade
// ---------------------------------------------------------------------

export function OpenWarrantyForm({ serialId }: { serialId: string }) {
  const { message, pending, run } = useAction();
  const [complaint, setComplaint] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  return (
    <form
      className="flex flex-col gap-2"
      data-testid="warranty-open-form"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => openWarrantyAction({ idempotencyKey: key, serialId, complaint }),
          (r) => (r.ok ? `Atendimento ${r.data.code} aberto${r.data.withinWarranty ? " dentro da garantia" : " fora da garantia"}.` : ""),
        );
      }}
    >
      <label className="flex flex-col gap-1">
        <span className={label}>Problema relatado pelo cliente</span>
        <textarea className={`${input} min-h-20`} data-testid="warranty-complaint" maxLength={1000} onChange={(e) => setComplaint(e.target.value)} value={complaint} />
      </label>
      <button className={primary} data-testid="warranty-open" disabled={pending || complaint.trim().length < 3} type="submit">
        Abrir atendimento de garantia
      </button>
      <Message testId="warranty-open-message" value={message} />
    </form>
  );
}

export function SerialUnitActions({ serialId, status }: { serialId: string; status: string }) {
  const { message, pending, run } = useAction();
  if (status !== "sold" && status !== "defective") return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === "sold" ? (
        <button className={secondary} data-testid="serial-restock" disabled={pending} onClick={() => run(() => restockSerialAction({ serialId }), () => "Unidade de volta ao estoque.")} type="button">
          Voltou ao estoque (pós-venda)
        </button>
      ) : (
        <button
          className={secondary}
          data-testid="serial-return-supplier"
          disabled={pending}
          onClick={() => run(() => returnToSupplierAction({ serialId, note: "" }), () => "Registrada a devolução ao fornecedor.")}
          type="button"
        >
          Devolver ao fornecedor
        </button>
      )}
      <Message testId="serial-unit-message" value={message} />
    </div>
  );
}

// ---------------------------------------------------------------------
// Atendimento
// ---------------------------------------------------------------------

export function WarrantyClaimForms({ claimId, code, status, withinWarranty }: { claimId: string; code: string; status: string; withinWarranty: boolean }) {
  const diagnose = useAction();
  const resolve = useAction();
  const [diagnosis, setDiagnosis] = useState("");
  const [resolution, setResolution] = useState<string>(withinWarranty ? "replaced" : "rejected");
  const [replacement, setReplacement] = useState("");
  const [note, setNote] = useState("");
  if (status === "resolved") return null;
  return (
    <div className="flex flex-col gap-4">
      {status === "open" ? (
        <form
          className="flex flex-col gap-2"
          data-testid={`warranty-diagnose-${code}`}
          onSubmit={(e) => {
            e.preventDefault();
            diagnose.run(() => diagnoseWarrantyAction({ claimId, diagnosis }), () => "Diagnóstico registrado.");
          }}
        >
          <label className="flex flex-col gap-1">
            <span className={label}>Diagnóstico</span>
            <textarea className={`${input} min-h-16`} data-testid="warranty-diagnosis" maxLength={2000} onChange={(e) => setDiagnosis(e.target.value)} value={diagnosis} />
          </label>
          <button className={secondary} data-testid="warranty-diagnose" disabled={diagnose.pending || diagnosis.trim().length < 3} type="submit">
            Registrar diagnóstico
          </button>
          <Message testId="warranty-diagnose-message" value={diagnose.message} />
        </form>
      ) : null}
      <form
        className="flex flex-col gap-2"
        data-testid={`warranty-resolve-${code}`}
        onSubmit={(e) => {
          e.preventDefault();
          resolve.run(
            () => resolveWarrantyAction({ claimId, resolution, replacementSerial: replacement, note }),
            (r) => (r.ok && r.data.replacement ? `Resolvido: unidade trocada pela ${r.data.replacement}.` : "Atendimento resolvido."),
          );
        }}
      >
        <label className="flex flex-col gap-1">
          <span className={label}>Resolução</span>
          <select className={input} data-testid="warranty-resolution" onChange={(e) => setResolution(e.target.value)} value={resolution}>
            {WARRANTY_RESOLUTIONS.filter((r) => withinWarranty || r !== "replaced").map((r) => (
              <option key={r} value={r}>
                {WARRANTY_RESOLUTION_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
        {resolution === "replaced" ? (
          <label className="flex flex-col gap-1">
            <span className={label}>Número de série da unidade nova (do estoque)</span>
            <input autoComplete="off" className={input} data-testid="warranty-replacement" onChange={(e) => setReplacement(e.target.value)} value={replacement} />
          </label>
        ) : null}
        <label className="flex flex-col gap-1">
          <span className={label}>{resolution === "rejected" ? "Motivo da recusa" : "Observação (opcional)"}</span>
          <input className={input} data-testid="warranty-note" maxLength={2000} onChange={(e) => setNote(e.target.value)} value={note} />
        </label>
        <button className={primary} data-testid="warranty-resolve" disabled={resolve.pending} type="submit">
          Resolver atendimento
        </button>
        <Message testId="warranty-resolve-message" value={resolve.message} />
      </form>
    </div>
  );
}
