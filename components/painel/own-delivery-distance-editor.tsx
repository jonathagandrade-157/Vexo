"use client";

import { useActionState, useId, useState } from "react";

import { SubmitButton } from "@/components/ui/submit-button";
import { DISTANCE_SCOPE_NOTE, type DistanceField, type DraftDistance } from "@/features/shipping/distance-draft";
import type { PlatformDistanceLimits } from "@/features/shipping/distance-pricing";
import { initialDistanceActionState, type DistanceActionState } from "@/features/shipping/distance-state";
import { formatBrasilia } from "@/lib/date/brasilia";

const FIELD = "min-h-11 w-full rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-3 font-body text-body-md text-on-surface disabled:opacity-60";
const LABEL = "font-body text-body-sm text-on-surface-variant";

type DistanceAction = (prev: DistanceActionState, formData: FormData) => Promise<DistanceActionState>;

/**
 * F-1d — editor do preço da entrega própria por DISTÂNCIA (só entre cidades). Serve o painel do lojista e a ficha do MASTER
 * (mesmo componente, mesma regra): a diferença é `tenantId` + `requireReason`. Os tetos da plataforma aparecem como ajuda; quem
 * confere de verdade é o servidor e o banco. Sem promessa de precisão: o texto de escopo é o decidido pelo CEO.
 */
export function OwnDeliveryDistanceEditor({
  action,
  initial,
  limits,
  canManage,
  storeAddressOk,
  tenantId,
  requireReason = false,
  adjustedByPlatformAt = null,
  testId = "own-delivery-distance",
}: {
  action: DistanceAction;
  initial: DraftDistance;
  limits: PlatformDistanceLimits;
  canManage: boolean;
  storeAddressOk: boolean;
  tenantId?: string;
  requireReason?: boolean;
  adjustedByPlatformAt?: string | null;
  testId?: string;
}) {
  const uid = useId();
  const [state, formAction] = useActionState(action, initialDistanceActionState);
  const [draft, setDraft] = useState<DraftDistance>(initial);
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state.saved) setDraft(state.saved);
  }

  const patch = (p: Partial<DraftDistance>) => setDraft((d) => ({ ...d, ...p }));
  const issueOf = (field: DistanceField) => (state.issues ?? []).find((i) => i.field === field)?.message;

  const input = (field: Exclude<DistanceField, "rounding">, label: string, opts: { placeholder?: string } = {}) => {
    const message = issueOf(field);
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <label className={LABEL} htmlFor={`${uid}-${field}`}>{label}</label>
        <input
          aria-describedby={message ? `${uid}-${field}-err` : undefined}
          aria-invalid={message ? true : undefined}
          className={FIELD}
          disabled={!canManage}
          id={`${uid}-${field}`}
          inputMode="decimal"
          onChange={(e) => patch({ [field]: e.target.value })}
          placeholder={opts.placeholder}
          value={draft[field]}
        />
        {message ? <p className="font-body text-body-sm text-error" id={`${uid}-${field}-err`} role="alert">{message}</p> : null}
      </div>
    );
  };

  return (
    <form action={formAction} className="flex flex-col gap-5 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6" data-testid={testId}>
      <div>
        <h2 className="font-headline text-headline-sm text-on-surface">Preço por distância (outras cidades)</h2>
        <p className="mt-1 font-body text-body-sm text-on-surface" data-testid={`${testId}-scope`}>{DISTANCE_SCOPE_NOTE}</p>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">
          Para uma cidade que você atende, o cliente paga o preço base (que já inclui alguns km) mais o valor por km que passar. A distância é uma estimativa
          entre a sua cidade e a do cliente. Se a zona por CEP ou bairro atender o endereço, ela vale no lugar.
        </p>
        {adjustedByPlatformAt ? (
          <p className="mt-2 rounded-lg bg-surface-container px-3 py-2 font-body text-body-sm text-on-surface" data-testid={`${testId}-platform-note`}>
            Ajustado pela plataforma em {formatBrasilia(adjustedByPlatformAt, "date")}
          </p>
        ) : null}
        {!storeAddressOk ? (
          <p className="mt-2 rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error" data-testid={`${testId}-no-address`} role="alert">
            Cadastre o endereço da loja (CEP, cidade e UF) em Configurações para ligar o preço por distância.
          </p>
        ) : null}
      </div>

      {tenantId ? <input name="tenantId" type="hidden" value={tenantId} /> : null}
      <input name="distance" type="hidden" value={JSON.stringify(draft)} />

      <label className="flex min-h-11 items-center gap-3 font-body text-body-md text-on-surface">
        <input checked={draft.enabled} className="h-5 w-5 accent-[var(--color-primary,currentColor)]" data-testid={`${testId}-enabled`} disabled={!canManage} onChange={(e) => patch({ enabled: e.target.checked })} type="checkbox" />
        Cobrar por distância nas entregas para outras cidades
      </label>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {input("basePrice", "Preço base (R$)", { placeholder: "8,00" })}
        {input("baseKm", "Km incluídos no preço base", { placeholder: "5" })}
        {input("perKmPrice", "R$ por km extra", { placeholder: "1,50" })}
        {input("maxRadiusKm", `Raio máximo (km, até ${limits.maxRadiusKm})`, { placeholder: "30" })}
        {input("routeFactor", `Fator de rota (${limits.minRouteFactor.toString().replace(".", ",")} a ${limits.maxRouteFactor.toString().replace(".", ",")})`, { placeholder: "1,3" })}
        <div className="flex min-w-0 flex-col gap-1">
          <label className={LABEL} htmlFor={`${uid}-rounding`}>Arredondar o frete para cima</label>
          <select className={FIELD} disabled={!canManage} id={`${uid}-rounding`} onChange={(e) => patch({ rounding: e.target.value as DraftDistance["rounding"] })} value={draft.rounding}>
            <option value="0">Sem arredondar</option>
            <option value="50">Para R$ 0,50</option>
            <option value="100">Para R$ 1,00</option>
          </select>
        </div>
        {input("minPrice", "Frete mínimo (R$, opcional)")}
        {input("maxPrice", "Frete máximo (R$, opcional)")}
        {input("estimatedDays", "Prazo em dias (opcional)", { placeholder: "2" })}
      </div>
      <p className="font-body text-body-sm text-on-surface-variant">
        O fator de rota corrige a linha reta, porque a rua nunca é reta (1,3 = 30% a mais). Cidade que a fonte de endereços não conhece, ou além do raio, não recebe
        entrega própria.
      </p>

      {requireReason && canManage ? (
        <div className="flex flex-col gap-1">
          <label className={LABEL} htmlFor={`${uid}-reason`}>Motivo da alteração (fica na auditoria)</label>
          <input className={FIELD} id={`${uid}-reason`} maxLength={500} minLength={5} name="reason" placeholder="Ex.: pedido do lojista por chamado" required />
        </div>
      ) : null}

      {state.status === "error" && state.message ? (
        <p className="rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error" role="alert">{state.message}</p>
      ) : null}
      {state.status === "success" ? <p className="font-body text-body-sm text-tone-success" data-testid={`${testId}-saved`} role="status">{state.message}</p> : null}

      {canManage ? (
        <div>
          <SubmitButton pendingLabel="Salvando…" result={state}>Salvar preço por distância</SubmitButton>
        </div>
      ) : null}
    </form>
  );
}
