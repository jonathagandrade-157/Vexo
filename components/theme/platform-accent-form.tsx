"use client";

import { useActionState } from "react";

import { ACCENT_PRESET_COPY, ACCENT_PRESET_IDS, type AccentArea, type AccentPresetId } from "@/features/theme/accent";
import { setPlatformAccentAction, type PlatformAccentState } from "@/features/theme/platform-accent-actions";

const INITIAL: PlatformAccentState = { status: "idle" };

/** Paleta padrão de uma área, editável só pelo MASTER (o suporte vê o valor em leitura, na página). */
export function PlatformAccentForm({ area, label, current }: { area: AccentArea; label: string; current: AccentPresetId }) {
  const [state, action, pending] = useActionState(setPlatformAccentAction, INITIAL);
  return (
    <form action={action} className="flex flex-col gap-2 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between" data-testid={`platform-accent-${area}`}>
      <input name="area" type="hidden" value={area} />
      <label className="font-body text-body-md text-on-surface" htmlFor={`platform-accent-${area}-value`}>
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="min-h-11 rounded-button border border-line bg-panel px-3 font-body text-body-md text-fg"
          defaultValue={current}
          id={`platform-accent-${area}-value`}
          name="value"
        >
          {ACCENT_PRESET_IDS.map((id) => (
            <option key={id} value={id}>
              {ACCENT_PRESET_COPY[id].name}
            </option>
          ))}
        </select>
        <button
          className="os-press min-h-11 rounded-button bg-accent px-4 font-label text-label-md text-on-accent hover:bg-accent-hover disabled:opacity-60"
          data-testid={`platform-accent-${area}-save`}
          disabled={pending}
          type="submit"
        >
          Salvar padrão
        </button>
      </div>
      {state.status !== "idle" ? (
        <p className={`basis-full font-body text-body-sm ${state.status === "error" ? "text-critical" : "text-fg-muted"}`} data-testid={`platform-accent-${area}-status`} role={state.status === "error" ? "alert" : "status"}>
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
