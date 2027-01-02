"use client";

import { useActionState, useId, useState } from "react";

import { SubmitButton } from "@/components/ui/submit-button";
import { weekdayName } from "@/features/shipping/delivery-schedule";
import { newSlotId, type DraftSchedule, type PlatformScheduleDefaults } from "@/features/shipping/schedule-draft";
import { initialScheduleActionState, type ScheduleActionState } from "@/features/shipping/schedule-state";
import { formatBrasilia } from "@/lib/date/brasilia";

const FIELD = "min-h-11 w-full rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-3 font-body text-body-md text-on-surface disabled:opacity-60";
const LABEL = "font-body text-body-sm text-on-surface-variant";

type ScheduleAction = (prev: ScheduleActionState, formData: FormData) => Promise<ScheduleActionState>;

/**
 * F-1b — editor do agendamento da entrega própria (dia e faixa de horário, limite de pedidos por faixa). Serve o painel do
 * lojista e a ficha do MASTER (mesmo componente, mesma regra): a diferença é `tenantId` + `requireReason`. Os tetos da
 * plataforma aparecem como ajuda; quem confere de verdade é o servidor e o banco.
 */
export function OwnDeliveryScheduleEditor({
  action,
  initial,
  platform,
  canManage,
  tenantId,
  requireReason = false,
  adjustedByPlatformAt = null,
  testId = "own-delivery-schedule",
}: {
  action: ScheduleAction;
  initial: DraftSchedule;
  platform: PlatformScheduleDefaults;
  canManage: boolean;
  tenantId?: string;
  requireReason?: boolean;
  adjustedByPlatformAt?: string | null;
  testId?: string;
}) {
  const uid = useId();
  const [state, formAction] = useActionState(action, initialScheduleActionState);
  const [draft, setDraft] = useState<DraftSchedule>(initial);
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state.saved) setDraft(state.saved);
  }

  const patch = (p: Partial<DraftSchedule>) => setDraft((d) => ({ ...d, ...p }));
  const updateSlot = (index: number, p: Partial<DraftSchedule["slots"][number]>) => setDraft((d) => ({ ...d, slots: d.slots.map((s, i) => (i === index ? { ...s, ...p } : s)) }));
  const toggleDay = (day: number) => setDraft((d) => ({ ...d, weekdays: d.weekdays.includes(day) ? d.weekdays.filter((x) => x !== day) : [...d.weekdays, day].sort((a, b) => a - b) }));
  const slotIssues = (index: number) => (state.issues ?? []).filter((i) => i.slotIndex === index);
  const generalIssues = (state.issues ?? []).filter((i) => i.slotIndex === null);
  const { limits } = platform;

  return (
    <form action={formAction} className="flex flex-col gap-5 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6" data-testid={testId}>
      <div>
        <h2 className="font-headline text-headline-sm text-on-surface">Agendamento da entrega própria</h2>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">
          Ligado, o cliente escolhe o dia e a faixa de horário ao comprar com entrega própria. Faixas lotadas ou que já passaram ficam bloqueadas para ele.
        </p>
        {adjustedByPlatformAt ? (
          <p className="mt-2 rounded-lg bg-surface-container px-3 py-2 font-body text-body-sm text-on-surface" data-testid={`${testId}-platform-note`}>
            Ajustado pela plataforma em {formatBrasilia(adjustedByPlatformAt, "date")}
          </p>
        ) : null}
      </div>

      {tenantId ? <input name="tenantId" type="hidden" value={tenantId} /> : null}
      <input name="schedule" type="hidden" value={JSON.stringify(draft)} />

      <label className="flex min-h-11 items-center gap-3 font-body text-body-md text-on-surface">
        <input checked={draft.enabled} className="h-5 w-5 accent-[var(--color-primary,currentColor)]" data-testid={`${testId}-enabled`} disabled={!canManage} onChange={(e) => patch({ enabled: e.target.checked })} type="checkbox" />
        Agendar entregas (o cliente escolhe dia e horário)
      </label>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label className={LABEL} htmlFor={`${uid}-lead`}>Antecedência mínima (horas, máx. {limits.maxLeadHours})</label>
          <input className={FIELD} disabled={!canManage} id={`${uid}-lead`} inputMode="numeric" onChange={(e) => patch({ leadHours: e.target.value })} value={draft.leadHours} />
        </div>
        <div className="flex flex-col gap-1">
          <label className={LABEL} htmlFor={`${uid}-days`}>Até quantos dias à frente (máx. {limits.maxDaysAhead})</label>
          <input className={FIELD} disabled={!canManage} id={`${uid}-days`} inputMode="numeric" onChange={(e) => patch({ maxDaysAhead: e.target.value })} value={draft.maxDaysAhead} />
        </div>
      </div>

      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className={LABEL}>Dias da semana em que você entrega</legend>
        <div className="flex flex-wrap gap-2">
          {[0, 1, 2, 3, 4, 5, 6].map((day) => (
            <label className="flex min-h-11 items-center gap-2 rounded-lg border border-outline-variant/40 px-3 font-body text-body-sm text-on-surface" key={day}>
              <input checked={draft.weekdays.includes(day)} className="h-4 w-4 accent-[var(--color-primary,currentColor)]" disabled={!canManage} onChange={() => toggleDay(day)} type="checkbox" value={day} />
              <span className="capitalize">{weekdayName(day)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {draft.slots.map((slot, index) => {
        const base = `${uid}-s${index}`;
        const issues = slotIssues(index);
        return (
          <fieldset className="flex min-w-0 flex-col gap-3 rounded-lg border border-outline-variant/40 bg-surface-container-lowest p-3 md:p-4" data-testid={`${testId}-slot`} key={slot.id || `new-${index}`}>
            <legend className="px-1 font-label text-label-md text-on-surface">Faixa {index + 1}</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor={`${base}-start`}>Início</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-start`} onChange={(e) => updateSlot(index, { start: e.target.value })} type="time" value={slot.start} />
              </div>
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor={`${base}-end`}>Fim</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-end`} onChange={(e) => updateSlot(index, { end: e.target.value })} type="time" value={slot.end} />
              </div>
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor={`${base}-cap`}>Pedidos por faixa (vazio = sem limite)</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-cap`} inputMode="numeric" onChange={(e) => updateSlot(index, { capacity: e.target.value })} placeholder="10" value={slot.capacity} />
              </div>
            </div>
            {canManage ? (
              <div>
                <button className="min-h-11 rounded-lg px-3 font-label text-label-md text-error hover:bg-error-container/10" onClick={() => setDraft((d) => ({ ...d, slots: d.slots.filter((_, i) => i !== index) }))} type="button">
                  Remover faixa
                </button>
              </div>
            ) : null}
            {issues.length > 0 ? (
              <ul className="flex flex-col gap-1" data-testid={`${testId}-slot-issues`} role="alert">
                {issues.map((i, k) => (
                  <li className="font-body text-body-sm text-error" key={k}>{i.message}</li>
                ))}
              </ul>
            ) : null}
          </fieldset>
        );
      })}

      {canManage ? (
        <div>
          <button
            className="min-h-11 rounded-lg border border-dashed border-primary/40 px-4 font-label text-label-md text-primary disabled:opacity-60"
            data-testid={`${testId}-add-slot`}
            disabled={draft.slots.length >= limits.maxSlots}
            onClick={() => setDraft((d) => ({ ...d, slots: [...d.slots, { id: newSlotId(d.slots.map((s) => s.id)), start: "", end: "", capacity: "" }] }))}
            type="button"
          >
            + Adicionar faixa de horário
          </button>
        </div>
      ) : null}

      {requireReason && canManage ? (
        <div className="flex flex-col gap-1">
          <label className={LABEL} htmlFor={`${uid}-reason`}>Motivo da alteração (fica na auditoria)</label>
          <input className={FIELD} id={`${uid}-reason`} maxLength={500} minLength={5} name="reason" placeholder="Ex.: pedido do lojista por chamado" required />
        </div>
      ) : null}

      {generalIssues.length > 0 ? (
        <ul className="flex flex-col gap-1" role="alert">
          {generalIssues.map((i, k) => (
            <li className="font-body text-body-sm text-error" key={k}>{i.message}</li>
          ))}
        </ul>
      ) : null}
      {state.status === "error" && state.message && generalIssues.length === 0 ? (
        <p className="rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error" role="alert">{state.message}</p>
      ) : null}
      {state.status === "success" ? <p className="font-body text-body-sm text-tone-success" data-testid={`${testId}-saved`} role="status">{state.message}</p> : null}

      {canManage ? (
        <div>
          <SubmitButton pendingLabel="Salvando…" result={state}>Salvar agendamento</SubmitButton>
        </div>
      ) : null}
    </form>
  );
}
