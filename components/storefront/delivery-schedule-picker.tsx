"use client";

import { useEffect, useId, useMemo, useState } from "react";

import { buildDayOptions } from "@/features/shipping/delivery-schedule";
import type { StorefrontSchedule } from "@/features/shipping/delivery-schedule-data";

export interface ScheduleChoice {
  date: string;
  /** `null` = escolheu o dia e ainda não a faixa. */
  slotId: string | null;
}

/**
 * F-1b — dia e faixa de horário da entrega própria, no checkout. Faixa lotada ou que já passou aparece DESABILITADA com o motivo
 * escrito (não só em dica). Só envia `scheduledDate`/`scheduledSlot` quando há uma faixa disponível escolhida; o servidor
 * (`apply_shipping_to_order`) confere tudo de novo e recusa o que não vale.
 */
export function DeliverySchedulePicker({
  schedule,
  choice,
  onChange,
  error,
}: {
  schedule: StorefrontSchedule;
  choice: ScheduleChoice | null;
  onChange: (choice: ScheduleChoice) => void;
  error: string | null;
}) {
  const id = useId();
  // A primeira pintura usa o instante do servidor (igual ao HTML que veio); depois segue o relógio do aparelho, a cada minuto.
  const [now, setNow] = useState(() => new Date(schedule.serverNow));
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const days = useMemo(() => buildDayOptions(schedule.config, now, schedule.taken), [schedule, now]);
  const firstOpen = days.find((d) => d.slots.some((s) => s.status === "available"));
  const activeDay = days.find((d) => d.date === choice?.date) ?? firstOpen ?? days[0];
  const chosenSlot = activeDay?.slots.find((s) => s.id === choice?.slotId && s.status === "available") ?? null;

  if (!activeDay) {
    return (
      <p className="font-body text-body-sm text-on-surface-variant" data-testid="delivery-schedule-none">
        Não há dias disponíveis para agendar a entrega no momento.
      </p>
    );
  }

  return (
    <fieldset className="mt-4 flex min-w-0 flex-col gap-3 rounded-lg border border-outline-variant/40 bg-surface-container-lowest p-4" data-testid="delivery-schedule">
      <legend className="px-1 font-label text-label-md text-on-surface">Dia e horário da entrega</legend>

      <div className="flex flex-col gap-1">
        <label className="font-label text-label-sm text-on-surface-variant" htmlFor={`${id}-day`}>
          Dia
        </label>
        <select
          className="min-h-11 rounded-lg border border-outline-variant/60 bg-surface px-3 font-body text-body-md text-on-surface"
          data-testid="delivery-schedule-day"
          id={`${id}-day`}
          onChange={(e) => onChange({ date: e.target.value, slotId: null })}
          value={activeDay.date}
        >
          {days.map((d) => (
            <option key={d.date} value={d.date}>
              {d.label}
              {d.slots.every((s) => s.status !== "available") ? " — sem horários" : ""}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-2" role="radiogroup" aria-label="Faixa de horário">
        {activeDay.slots.map((slot) => {
          const disabled = slot.status !== "available";
          const checked = chosenSlot?.id === slot.id;
          return (
            <label
              className={`flex min-h-11 items-center justify-between gap-3 rounded-lg border px-4 py-2 transition-colors ${
                disabled ? "cursor-not-allowed border-outline-variant/30 bg-surface-container opacity-70" : "cursor-pointer"
              } ${checked ? "border-[var(--store-primary)]/50 bg-[var(--store-primary)]/10" : disabled ? "" : "border-outline-variant/40"}`}
              data-status={slot.status}
              data-testid="delivery-schedule-slot"
              key={slot.id}
            >
              <span className="flex items-center gap-3">
                <input
                  aria-describedby={disabled ? `${id}-${slot.id}-reason` : undefined}
                  checked={checked}
                  className="h-4 w-4 accent-[var(--store-primary)]"
                  disabled={disabled}
                  name={`${id}-slot`}
                  onChange={() => onChange({ date: activeDay.date, slotId: slot.id })}
                  type="radio"
                />
                <span className="font-body text-body-sm text-on-surface">{slot.label}</span>
              </span>
              {slot.reason ? (
                <span className="font-body text-body-sm text-on-surface-variant" id={`${id}-${slot.id}-reason`}>
                  {slot.reason}
                </span>
              ) : null}
            </label>
          );
        })}
      </div>

      {chosenSlot ? (
        <>
          <input name="scheduledDate" type="hidden" value={activeDay.date} />
          <input name="scheduledSlot" type="hidden" value={chosenSlot.id} />
        </>
      ) : null}

      {error ? (
        <p className="font-body text-body-sm text-error" data-testid="delivery-schedule-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
