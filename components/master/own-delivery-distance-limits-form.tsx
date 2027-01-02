"use client";

import { useActionState, useId } from "react";

import { SubmitButton } from "@/components/ui/submit-button";
import type { PlatformDistanceLimits } from "@/features/shipping/distance-pricing";
import { initialDistanceLimitsActionState, type DistanceLimitsActionState } from "@/features/shipping/distance-state";

const FIELD = "min-h-11 w-full rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-3 font-body text-body-md text-on-surface disabled:opacity-60";
const LABEL = "font-body text-body-sm text-on-surface-variant";

type Action = (prev: DistanceLimitsActionState, formData: FormData) => Promise<DistanceLimitsActionState>;

const show = (n: number) => String(n).replace(".", ",");

/**
 * F-1d — tetos da PLATAFORMA para o preço por distância: o raio máximo que nenhuma loja pode passar e a faixa do fator de rota.
 * Só o MASTER grava (motivo obrigatório, auditoria sem loja); o suporte só lê. Baixar um teto não mexe nas lojas já configuradas.
 */
export function OwnDeliveryDistanceLimitsForm({ action, initial, canManage }: { action: Action; initial: PlatformDistanceLimits; canManage: boolean }) {
  const uid = useId();
  const [state, formAction] = useActionState(action, initialDistanceLimitsActionState);

  const field = (name: string, label: string, value: number) => (
    <div className="flex min-w-0 flex-col gap-1">
      <label className={LABEL} htmlFor={`${uid}-${name}`}>{label}</label>
      <input className={FIELD} defaultValue={show(value)} disabled={!canManage} id={`${uid}-${name}`} inputMode="decimal" name={name} required />
    </div>
  );

  return (
    <form action={formAction} className="flex flex-col gap-4" data-testid="platform-distance-limits">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {field("maxRadiusKm", "Teto: raio máximo (km, 1–300)", initial.maxRadiusKm)}
        {field("defaultRouteFactor", "Padrão loja nova: fator de rota", initial.defaultRouteFactor)}
        {field("minRouteFactor", "Teto: fator de rota mínimo (≥ 1)", initial.minRouteFactor)}
        {field("maxRouteFactor", "Teto: fator de rota máximo (≤ 5)", initial.maxRouteFactor)}
      </div>

      {canManage ? (
        <div className="flex flex-col gap-1">
          <label className={LABEL} htmlFor={`${uid}-reason`}>Motivo da alteração (fica na auditoria)</label>
          <input className={FIELD} id={`${uid}-reason`} maxLength={500} minLength={5} name="reason" required />
        </div>
      ) : (
        <p className="font-body text-body-sm text-on-surface-variant">Somente leitura: quem altera é o MASTER.</p>
      )}

      {state.status === "error" && state.message ? <p className="rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error" role="alert">{state.message}</p> : null}
      {state.status === "success" ? <p className="font-body text-body-sm text-tone-success" data-testid="platform-distance-limits-saved" role="status">{state.message}</p> : null}
      {canManage ? <div><SubmitButton pendingLabel="Salvando…" result={state}>Salvar limites</SubmitButton></div> : null}
    </form>
  );
}
