"use client";

import { useActionState, useId, useState } from "react";

import { SubmitButton } from "@/components/ui/submit-button";
import { weekdayName } from "@/features/shipping/delivery-schedule";
import type { PlatformScheduleDefaults } from "@/features/shipping/schedule-draft";
import { initialPlatformLimitsActionState, type PlatformLimitsActionState } from "@/features/shipping/schedule-state";

const FIELD = "min-h-11 w-full rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-3 font-body text-body-md text-on-surface disabled:opacity-60";
const LABEL = "font-body text-body-sm text-on-surface-variant";

type Action = (prev: PlatformLimitsActionState, formData: FormData) => Promise<PlatformLimitsActionState>;

/**
 * F-1b — tetos e padrões da PLATAFORMA para o agendamento da entrega própria: o que nenhuma loja pode passar e o que uma loja
 * nova recebe de início. Só o MASTER grava (motivo obrigatório, auditoria sem loja); o suporte só lê. Baixar um teto não mexe nas
 * lojas já configuradas — vale na próxima gravação de cada uma.
 */
export function OwnDeliveryPlatformLimitsForm({ action, initial, canManage }: { action: Action; initial: PlatformScheduleDefaults; canManage: boolean }) {
  const uid = useId();
  const [state, formAction] = useActionState(action, initialPlatformLimitsActionState);
  const [weekdays, setWeekdays] = useState<number[]>(initial.defaultWeekdays);
  const [slots, setSlots] = useState(initial.suggestedSlots);
  const toggle = (d: number) => setWeekdays((list) => (list.includes(d) ? list.filter((x) => x !== d) : [...list, d].sort((a, b) => a - b)));

  const number = (name: string, label: string, value: number) => (
    <div className="flex flex-col gap-1">
      <label className={LABEL} htmlFor={`${uid}-${name}`}>{label}</label>
      <input className={FIELD} defaultValue={value} disabled={!canManage} id={`${uid}-${name}`} inputMode="numeric" name={name} required />
    </div>
  );

  return (
    <form action={formAction} className="flex flex-col gap-4" data-testid="platform-delivery-limits">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {number("maxDaysAhead", "Teto: dias à frente (1–90)", initial.limits.maxDaysAhead)}
        {number("maxSlots", "Teto: faixas por loja (1–12)", initial.limits.maxSlots)}
        {number("maxCapacity", "Teto: pedidos por faixa (1–1000)", initial.limits.maxCapacity)}
        {number("maxLeadHours", "Teto: antecedência em horas (0–168)", initial.limits.maxLeadHours)}
        {number("defaultLeadHours", "Padrão loja nova: antecedência (horas)", initial.defaultLeadHours)}
        {number("defaultMaxDaysAhead", "Padrão loja nova: dias à frente", initial.defaultMaxDaysAhead)}
      </div>

      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className={LABEL}>Padrão loja nova: dias da semana</legend>
        <div className="flex flex-wrap gap-2">
          {[0, 1, 2, 3, 4, 5, 6].map((d) => (
            <label className="flex min-h-11 items-center gap-2 rounded-lg border border-outline-variant/40 px-3 font-body text-body-sm text-on-surface" key={d}>
              <input checked={weekdays.includes(d)} className="h-4 w-4 accent-[var(--color-primary,currentColor)]" disabled={!canManage} name="defaultWeekdays" onChange={() => toggle(d)} type="checkbox" value={d} />
              <span className="capitalize">{weekdayName(d)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className={LABEL}>Padrão loja nova: faixas sugeridas</legend>
        <input name="suggestedSlots" type="hidden" value={JSON.stringify(slots)} />
        {slots.map((s, i) => (
          <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]" key={i}>
            <div className="flex min-w-0 flex-col gap-1">
              <label className={LABEL} htmlFor={`${uid}-ss${i}`}>Início</label>
              <input className={FIELD} disabled={!canManage} id={`${uid}-ss${i}`} onChange={(e) => setSlots((l) => l.map((x, k) => (k === i ? { ...x, start: e.target.value } : x)))} type="time" value={s.start} />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label className={LABEL} htmlFor={`${uid}-se${i}`}>Fim</label>
              <input className={FIELD} disabled={!canManage} id={`${uid}-se${i}`} onChange={(e) => setSlots((l) => l.map((x, k) => (k === i ? { ...x, end: e.target.value } : x)))} type="time" value={s.end} />
            </div>
            {canManage ? (
              <button aria-label={`Remover faixa sugerida ${i + 1}`} className="col-span-2 min-h-11 justify-self-start rounded-lg px-3 sm:col-span-1 font-label text-label-md text-error" onClick={() => setSlots((l) => l.filter((_, k) => k !== i))} type="button">Remover</button>
            ) : null}
          </div>
        ))}
        {canManage ? (
          <div>
            <button className="min-h-11 rounded-lg border border-dashed border-primary/40 px-4 font-label text-label-md text-primary" onClick={() => setSlots((l) => [...l, { start: "", end: "" }])} type="button">+ Adicionar faixa sugerida</button>
          </div>
        ) : null}
      </fieldset>

      {canManage ? (
        <div className="flex flex-col gap-1">
          <label className={LABEL} htmlFor={`${uid}-reason`}>Motivo da alteração (fica na auditoria)</label>
          <input className={FIELD} id={`${uid}-reason`} maxLength={500} minLength={5} name="reason" required />
        </div>
      ) : (
        <p className="font-body text-body-sm text-on-surface-variant">Somente leitura: quem altera é o MASTER.</p>
      )}

      {state.status === "error" && state.message ? <p className="rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error" role="alert">{state.message}</p> : null}
      {state.status === "success" ? <p className="font-body text-body-sm text-tone-success" data-testid="platform-delivery-limits-saved" role="status">{state.message}</p> : null}
      {canManage ? <div><SubmitButton pendingLabel="Salvando…" result={state}>Salvar limites e padrões</SubmitButton></div> : null}
    </form>
  );
}
