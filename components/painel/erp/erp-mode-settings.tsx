"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { changeErpModeAction, previewErpModeChangeAction } from "@/features/erp/erp-actions";
import {
  ERP_DIVERGENCE_REASONS,
  ERP_DOMAIN_LABELS,
  ERP_DOMAINS,
  NATIVE_AUTHORITIES,
  type ErpAuthorities,
  type ErpMode,
  type ErpModeChange,
  type ErpPreview,
  type ErpSettings,
} from "@/features/erp/erp-schema";
import { formatBrasilia } from "@/lib/date/brasilia";

function formatDateTime(value: string): string {
  return formatBrasilia(value, "dateTime");
}

const MODE_LABEL: Record<ErpMode, string> = { native: "Only Seller como ERP principal", connected: "ERP conectado" };

/** Quem controla cada dado hoje (somente leitura). */
export function ErpAuthorityTable({ settings }: { settings: ErpSettings }) {
  return (
    <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" data-testid="erp-authorities">
      {ERP_DOMAINS.map((domain) => {
        const byErp = settings.authorities[domain] === "erp";
        return (
          <li className="flex flex-col gap-1 rounded-lg border border-surface-container-highest p-3" data-testid={`erp-authority-${domain}`} key={domain}>
            <span className="font-label text-label-md text-on-surface">{ERP_DOMAIN_LABELS[domain].title}</span>
            <span className="font-body text-body-sm text-on-surface-variant">{ERP_DOMAIN_LABELS[domain].hint}</span>
            <span className={`mt-1 w-fit rounded-full px-2 py-0.5 font-label text-label-sm ${byErp ? "bg-tertiary-container text-on-tertiary-container" : "bg-primary-container text-on-primary-container"}`}>
              {byErp ? `Controlado por ${settings.erpName ?? "ERP"}` : "Controlado pela Only Seller"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Troca de modo com prévia: primeiro a VEXO calcula as divergências de
 * estoque; havendo alguma, a troca só segue com uma escolha explícita.
 */
export function ErpModeForm({ settings }: { settings: ErpSettings }) {
  const router = useRouter();
  const [mode, setMode] = useState<ErpMode>(settings.mode);
  const [erpName, setErpName] = useState(settings.erpName ?? "");
  const [authorities, setAuthorities] = useState<ErpAuthorities>(settings.mode === "connected" ? settings.authorities : { ...NATIVE_AUTHORITIES, stock: "erp" });
  const [preview, setPreview] = useState<ErpPreview | null>(null);
  const [resolution, setResolution] = useState<"keep_vexo" | "use_erp" | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const input = () => ({ mode, erpName: erpName.trim() || undefined, authorities: mode === "native" ? NATIVE_AUTHORITIES : authorities, resolution });
  const reset = () => {
    setPreview(null);
    setResolution(null);
    setMessage(null);
  };

  return (
    <form
      className="flex flex-col gap-5"
      data-testid="erp-mode-form"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setMessage(null);
          if (!preview) {
            const r = await previewErpModeChangeAction(input());
            if (!r.ok) setMessage({ kind: "error", text: r.error });
            else setPreview(r.data);
            return;
          }
          if (preview.divergences.length > 0 && !resolution) {
            setMessage({ kind: "error", text: "Escolha qual saldo manter antes de confirmar." });
            return;
          }
          const r = await changeErpModeAction(input());
          if (!r.ok) {
            setMessage({ kind: "error", text: r.error });
            setPreview(null);
            return;
          }
          setMessage({ kind: "success", text: "Modo atualizado." });
          setPreview(null);
          setResolution(null);
          router.refresh();
        });
      }}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-label text-label-md text-on-surface">Modo</legend>
        {(["native", "connected"] as ErpMode[]).map((m) => (
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-surface-container-highest p-3 has-[:checked]:border-primary" key={m}>
            <input
              checked={mode === m}
              className="mt-1"
              name="erp-mode"
              onChange={() => {
                setMode(m);
                reset();
              }}
              type="radio"
              value={m}
            />
            <span className="flex flex-col">
              <span className="font-label text-label-md text-on-surface">{MODE_LABEL[m]}</span>
              <span className="font-body text-body-sm text-on-surface-variant">
                {m === "native"
                  ? "A Only Seller é a fonte oficial de catálogo, preço, estoque, fiscal e financeiro."
                  : "Um ERP externo controla os dados que você marcar. A Only Seller vende, baixa na hora para não vender o que não existe e envia cada movimento ao ERP; a confirmação dele nunca baixa de novo."}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {mode === "connected" ? (
        <div className="flex flex-col gap-4">
          <label className="flex max-w-sm flex-col gap-1">
            <span className="font-label text-label-md text-on-surface">Nome do ERP</span>
            <input
              className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface"
              data-testid="erp-name"
              maxLength={80}
              onChange={(e) => {
                setErpName(e.target.value);
                reset();
              }}
              placeholder="Ex.: Bling, Omie, Tiny"
              value={erpName}
            />
          </label>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 font-label text-label-md text-on-surface">Quem controla cada dado</legend>
            {ERP_DOMAINS.map((domain) => (
              <div className="flex flex-col gap-2 rounded-lg border border-surface-container-highest p-3 sm:flex-row sm:items-center sm:justify-between" key={domain}>
                <span className="flex flex-col">
                  <span className="font-label text-label-md text-on-surface">{ERP_DOMAIN_LABELS[domain].title}</span>
                  <span className="font-body text-body-sm text-on-surface-variant">{ERP_DOMAIN_LABELS[domain].hint}</span>
                </span>
                <span className="flex gap-3">
                  {(["vexo", "erp"] as const).map((a) => (
                    <label className="flex items-center gap-1.5 font-body text-body-sm text-on-surface" key={a}>
                      <input
                        checked={authorities[domain] === a}
                        data-testid={`erp-choose-${domain}-${a}`}
                        name={`erp-${domain}`}
                        onChange={() => {
                          setAuthorities((prev) => ({ ...prev, [domain]: a }));
                          reset();
                        }}
                        type="radio"
                      />
                      {a === "vexo" ? "Only Seller" : "ERP"}
                    </label>
                  ))}
                </span>
              </div>
            ))}
          </fieldset>
        </div>
      ) : null}

      {preview ? (
        <div className="flex flex-col gap-3 rounded-lg bg-surface-container-low p-4" data-testid="erp-preview">
          {preview.divergences.length === 0 ? (
            <p className="font-body text-body-sm text-on-surface">
              {preview.stockAuthorityChanges ? "Saldos conferidos: Only Seller e ERP batem em todos os itens." : "Nenhuma mudança no controle do estoque."} Confirme para aplicar.
            </p>
          ) : (
            <>
              <p className="font-body text-body-sm text-on-surface">
                {preview.divergences.length} item(ns) com saldo divergente. Escolha qual valor vale; a escolha fica registrada no histórico.
              </p>
              <ul className="flex max-h-64 flex-col divide-y divide-surface-container-highest overflow-auto rounded-lg border border-surface-container-highest" data-testid="erp-divergences">
                {preview.divergences.map((d) => (
                  <li className="flex flex-col p-2 font-body text-body-sm" key={d.inventoryId}>
                    <span className="font-label text-label-md text-on-surface">{d.label}</span>
                    <span className="text-on-surface-variant">
                      Only Seller <strong className="text-on-surface">{d.vexoQuantity}</strong> · ERP <strong className="text-on-surface">{d.erpQuantity ?? "—"}</strong>
                      {d.pendingDelta !== 0 ? ` · ${d.pendingDelta > 0 ? "+" : ""}${d.pendingDelta} não confirmado(s)` : ""} · {ERP_DIVERGENCE_REASONS[d.reason]}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="flex flex-col gap-2">
                <label className="flex items-center gap-2 font-body text-body-sm text-on-surface">
                  <input checked={resolution === "keep_vexo"} data-testid="erp-resolution-keep" name="erp-resolution" onChange={() => setResolution("keep_vexo")} type="radio" />
                  Manter o saldo da Only Seller
                </label>
                <label className="flex items-center gap-2 font-body text-body-sm text-on-surface">
                  <input checked={resolution === "use_erp"} data-testid="erp-resolution-erp" name="erp-resolution" onChange={() => setResolution("use_erp")} type="radio" />
                  Usar o saldo do ERP
                </label>
              </div>
            </>
          )}
        </div>
      ) : null}

      {message ? (
        <p className={`font-body text-body-sm ${message.kind === "error" ? "text-error" : "text-primary"}`} data-testid="erp-message" role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </p>
      ) : null}

      <div className="flex gap-3">
        <button
          className="rounded-lg bg-primary px-4 py-2.5 font-label text-label-md text-on-primary disabled:opacity-60"
          data-testid="erp-submit"
          disabled={pending}
          type="submit"
        >
          {pending ? "Aguarde…" : preview ? "Confirmar troca" : "Ver prévia"}
        </button>
        {preview ? (
          <button className="rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface" onClick={reset} type="button">
            Cancelar
          </button>
        ) : null}
      </div>
    </form>
  );
}

export function ErpModeHistory({ items }: { items: ErpModeChange[] }) {
  if (items.length === 0) {
    return <p className="font-body text-body-sm text-on-surface-variant">Nenhuma troca de modo ainda.</p>;
  }
  return (
    <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="erp-history">
      {items.map((h) => (
        <li className="flex flex-col p-3 font-body text-body-sm" key={h.id}>
          <span className="text-on-surface">
            {MODE_LABEL[h.fromMode]} → {MODE_LABEL[h.toMode]}
            {h.erpName ? ` (${h.erpName})` : ""}
          </span>
          <span className="text-on-surface-variant">
            {formatDateTime(h.createdAt)}
            {h.changedByName ? ` · ${h.changedByName}` : ""}
            {h.divergences > 0 ? ` · ${h.divergences} divergência(s): ${h.resolution === "use_erp" ? "usado o saldo do ERP" : "mantido o saldo da Only Seller"}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}
