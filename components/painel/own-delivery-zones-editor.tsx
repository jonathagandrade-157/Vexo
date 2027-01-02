"use client";

import { useActionState, useId, useState } from "react";

import { SubmitButton } from "@/components/ui/submit-button";
import { EMPTY_DRAFT_ZONE, type DraftZone } from "@/features/shipping/zones-draft";
import { formatBrasilia } from "@/lib/date/brasilia";
import { initialZonesActionState, type ZonesActionState } from "@/features/shipping/zones-state";

const MAX_ZONES = 20;

const FIELD = "min-h-11 w-full rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-3 font-body text-body-md text-on-surface disabled:opacity-60";
const AREA = `${FIELD} py-2`;
const LABEL = "font-body text-body-sm text-on-surface-variant";

type ZonesAction = (prev: ZonesActionState, formData: FormData) => Promise<ZonesActionState>;

/**
 * F-1a — editor das zonas de entrega própria. Serve o painel do lojista e a ficha do MASTER (mesmo componente, mesma regra): a
 * diferença é `tenantId` + `requireReason` (o MASTER precisa dizer por quê). Toda conta é refeita no servidor e no banco; aqui é
 * só o formulário. Preço 0 = frete grátis na zona; "Frete grátis a partir de" vazio = nunca grátis.
 */
export function OwnDeliveryZonesEditor({
  action,
  initial,
  canManage,
  tenantId,
  requireReason = false,
  adjustedByPlatformAt = null,
  testId = "own-delivery-zones",
}: {
  action: ZonesAction;
  initial: DraftZone[];
  canManage: boolean;
  /** Só na ficha do MASTER: qual loja está sendo alterada. */
  tenantId?: string;
  requireReason?: boolean;
  /** Data (ISO) da última alteração feita pela plataforma, para o aviso ao lojista. */
  adjustedByPlatformAt?: string | null;
  testId?: string;
}) {
  const uid = useId();
  const [state, formAction] = useActionState(action, initialZonesActionState);
  const [zones, setZones] = useState<DraftZone[]>(initial);
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    // Depois de salvar, a lista passa a ter os ids gravados (senão salvar de novo duplicaria as zonas).
    if (state.saved) setZones(state.saved);
  }

  const update = (index: number, patch: Partial<DraftZone>) => setZones((list) => list.map((z, i) => (i === index ? { ...z, ...patch } : z)));
  const remove = (index: number) => setZones((list) => list.filter((_, i) => i !== index));
  const issuesFor = (index: number) => (state.issues ?? []).filter((i) => i.zoneIndex === index);
  const listIssues = (state.issues ?? []).filter((i) => i.zoneIndex === null);

  return (
    <form action={formAction} className="flex flex-col gap-5 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6" data-testid={testId}>
      <div>
        <h2 className="font-headline text-headline-sm text-on-surface">Áreas de entrega própria</h2>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">
          Defina onde você entrega e quanto cobra. O cliente só vê a entrega própria se o CEP dele cair em uma das zonas abaixo; fora delas, a opção não aparece.
        </p>
        {adjustedByPlatformAt ? (
          <p className="mt-2 rounded-lg bg-surface-container px-3 py-2 font-body text-body-sm text-on-surface" data-testid={`${testId}-platform-note`}>
            Ajustado pela plataforma em {formatBrasilia(adjustedByPlatformAt, "date")}
          </p>
        ) : null}
      </div>

      {tenantId ? <input name="tenantId" type="hidden" value={tenantId} /> : null}
      <input name="zones" type="hidden" value={JSON.stringify(zones)} />

      {zones.length === 0 ? (
        <p className="rounded-lg border border-dashed border-outline-variant/60 px-4 py-3 font-body text-body-sm text-on-surface-variant" data-testid={`${testId}-empty`}>
          Nenhuma zona cadastrada. Com a entrega própria ativa e nenhuma zona, a opção não aparece para nenhum cliente. Adicione ao menos uma zona.
        </p>
      ) : null}

      {zones.map((zone, index) => {
        const base = `${uid}-${index}`;
        const issues = issuesFor(index);
        return (
          <fieldset className="flex min-w-0 flex-col gap-3 rounded-lg border border-outline-variant/40 bg-surface-container-lowest p-3 md:p-4" data-testid={`${testId}-zone`} key={zone.id ?? `new-${index}`}>
            <legend className="px-1 font-label text-label-md text-on-surface">Zona {index + 1}{zone.name.trim() ? ` · ${zone.name.trim()}` : ""}</legend>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor={`${base}-name`}>Nome da zona</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-name`} maxLength={80} onChange={(e) => update(index, { name: e.target.value })} placeholder="Centro" value={zone.name} />
              </div>
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor={`${base}-price`}>Preço do frete (R$)</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-price`} inputMode="decimal" onChange={(e) => update(index, { price: e.target.value })} placeholder="8,00" value={zone.price} />
              </div>
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor={`${base}-days`}>Prazo (dias; 0 = hoje, 1 = amanhã)</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-days`} inputMode="numeric" onChange={(e) => update(index, { estimatedDays: e.target.value })} placeholder="1" value={zone.estimatedDays} />
              </div>
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor={`${base}-min`}>Pedido mínimo (R$, opcional)</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-min`} inputMode="decimal" onChange={(e) => update(index, { minOrder: e.target.value })} placeholder="50,00" value={zone.minOrder} />
              </div>
              <div className="flex flex-col gap-1 sm:col-span-2">
                <label className={LABEL} htmlFor={`${base}-free`}>Frete grátis a partir de (R$, opcional)</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-free`} inputMode="decimal" onChange={(e) => update(index, { freeAbove: e.target.value })} placeholder="200,00" value={zone.freeAbove} />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label className={LABEL} htmlFor={`${base}-zips`}>Faixas de CEP (uma por linha)</label>
              <textarea className={AREA} disabled={!canManage} id={`${base}-zips`} onChange={(e) => update(index, { zipRanges: e.target.value })} placeholder={"01000-000 a 01999-999\n02010-000"} rows={3} value={zone.zipRanges} />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_6rem]">
              <div className="flex flex-col gap-1 sm:col-span-2">
                <label className={LABEL} htmlFor={`${base}-hoods`}>Bairros (um por linha, opcional — exigem cidade e UF)</label>
                <textarea className={AREA} disabled={!canManage} id={`${base}-hoods`} onChange={(e) => update(index, { neighborhoods: e.target.value })} placeholder={"Vila Mariana\nSaúde"} rows={3} value={zone.neighborhoods} />
              </div>
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor={`${base}-city`}>Cidade dos bairros</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-city`} onChange={(e) => update(index, { city: e.target.value })} placeholder="São Paulo" value={zone.city} />
              </div>
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor={`${base}-uf`}>UF</label>
                <input className={FIELD} disabled={!canManage} id={`${base}-uf`} maxLength={2} onChange={(e) => update(index, { state: e.target.value })} placeholder="SP" value={zone.state} />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex min-h-11 items-center gap-2 font-body text-body-sm text-on-surface">
                <input checked={zone.active} className="h-5 w-5 accent-[var(--color-primary,currentColor)]" disabled={!canManage} onChange={(e) => update(index, { active: e.target.checked })} type="checkbox" />
                Zona ativa
              </label>
              {canManage ? (
                <button className="min-h-11 rounded-lg px-3 font-label text-label-md text-error hover:bg-error-container/10" onClick={() => remove(index)} type="button">
                  Remover zona
                </button>
              ) : null}
            </div>

            {issues.length > 0 ? (
              <ul className="flex flex-col gap-1" data-testid={`${testId}-zone-issues`} role="alert">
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
            data-testid={`${testId}-add`}
            disabled={zones.length >= MAX_ZONES}
            onClick={() => setZones((list) => [...list, { ...EMPTY_DRAFT_ZONE }])}
            type="button"
          >
            + Adicionar zona
          </button>
        </div>
      ) : null}

      {requireReason && canManage ? (
        <div className="flex flex-col gap-1">
          <label className={LABEL} htmlFor={`${uid}-reason`}>Motivo da alteração (fica na auditoria)</label>
          <input className={FIELD} id={`${uid}-reason`} maxLength={500} minLength={5} name="reason" placeholder="Ex.: pedido do lojista por chamado" required />
        </div>
      ) : null}

      {listIssues.length > 0 ? (
        <ul className="flex flex-col gap-1" role="alert">
          {listIssues.map((i, k) => (
            <li className="font-body text-body-sm text-error" key={k}>{i.message}</li>
          ))}
        </ul>
      ) : null}
      {state.status === "error" && state.message && listIssues.length === 0 ? (
        <p className="rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error" role="alert">{state.message}</p>
      ) : null}
      {state.status === "success" ? <p className="font-body text-body-sm text-tone-success" data-testid={`${testId}-saved`} role="status">{state.message}</p> : null}

      {canManage ? (
        <div>
          <SubmitButton pendingLabel="Salvando…" result={state}>Salvar zonas</SubmitButton>
        </div>
      ) : null}
    </form>
  );
}
