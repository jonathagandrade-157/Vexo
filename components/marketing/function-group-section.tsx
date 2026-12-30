import type { ReactNode } from "react";
import { Check } from "lucide-react";

import { FunctionIcon } from "@/components/marketing/function-icons";
import { HOMOLOGATION_LABEL, type FunctionGroup } from "@/features/marketing/site-functions";

export type SectionTone = "red" | "paper" | "ink";

/** Cores de cada bloco inteiro do site (JON-274). Texto sobre vermelho é branco puro: 4,61:1 (AA). */
export const TONES: Record<
  SectionTone,
  { section: string; muted: string; card: string; icon: string; badge: string; badgeHomologation: string }
> = {
  red: {
    section: "bg-brand-red text-brand-paper",
    muted: "text-brand-paper",
    card: "border-brand-paper/40 bg-brand-red-deep",
    icon: "bg-brand-paper text-brand-red-deep",
    badge: "text-brand-paper",
    badgeHomologation: "bg-brand-paper text-brand-red-deep",
  },
  paper: {
    section: "bg-brand-paper text-brand-paper-fg",
    muted: "text-brand-paper-muted",
    card: "border-brand-paper-line bg-brand-paper-soft",
    icon: "bg-brand-red text-brand-paper",
    badge: "text-brand-paper-muted",
    badgeHomologation: "border border-brand-paper-fg text-brand-paper-fg",
  },
  ink: {
    section: "bg-brand-ink text-brand-ink-fg",
    muted: "text-brand-ink-muted",
    card: "border-brand-ink-line bg-brand-ink-raised",
    icon: "bg-brand-red text-brand-paper",
    badge: "text-brand-ink-muted",
    badgeHomologation: "border border-brand-ink-fg text-brand-ink-fg",
  },
};

export function FunctionGroupSection({
  group,
  tone,
  id,
  aside,
}: {
  group: FunctionGroup;
  tone: SectionTone;
  id?: string;
  /** Prévia do produto ao lado da lista, quando houver. */
  aside?: ReactNode;
}) {
  const t = TONES[tone];
  return (
    <section aria-labelledby={`grupo-${group.id}`} className={`${t.section} px-5 py-16 md:px-10 md:py-24`} data-tone={tone} id={id ?? group.id}>
      <div className="mx-auto max-w-6xl">
        <h2 className="max-w-3xl text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl" id={`grupo-${group.id}`}>
          {group.title}
        </h2>
        <p className={`mt-4 max-w-2xl text-lg font-medium ${t.muted}`}>{group.lead}</p>

        {aside ? <div className="mt-10 max-w-xl">{aside}</div> : null}

        <ul className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {group.items.map((fn) => (
            <li
              className={`flex flex-col rounded-xl border p-6 ${t.card}`}
              data-function={fn.id}
              data-state={fn.state}
              key={fn.id}
            >
              <span className={`mb-4 inline-flex h-11 w-11 items-center justify-center rounded-lg ${t.icon}`}>
                <FunctionIcon id={fn.id} />
              </span>
              <h3 className="text-xl font-bold leading-tight">{fn.name}</h3>
              <p className={`mt-2 flex-1 text-base ${t.muted}`}>{fn.sentence}</p>
              <p className="mt-4">
                {fn.state === "homologation" ? (
                  <span
                    className={`inline-flex min-h-7 items-center rounded-full px-3 text-sm font-semibold ${t.badgeHomologation}`}
                    data-testid="badge-homologation"
                  >
                    {HOMOLOGATION_LABEL}
                  </span>
                ) : (
                  <span className={`inline-flex items-center gap-1.5 text-sm font-semibold ${t.badge}`} data-testid="badge-available">
                    <Check absoluteStrokeWidth aria-hidden="true" size={16} strokeWidth={2} />
                    Disponível
                  </span>
                )}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
