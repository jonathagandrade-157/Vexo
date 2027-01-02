"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { unlockTenantOwnerAction } from "@/features/master/lockout-actions";
import { updateTenantStatusAction, type TenantNextStatus } from "@/features/master/tenants-actions";
import { segmentLabel } from "@/features/settings/segments";
import { tenantRowAnchor } from "@/features/master/list-nav";
import type { MasterTenantRow } from "@/features/master/tenants-data";
import { HEALTH_BAND_LABELS, type HealthBand } from "@/features/master/health";
import { formatBrasilia } from "@/lib/date/brasilia";
import { Icon } from "@/components/ui/icon";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

const STATUS_LABELS: Record<string, string> = {
  active: "Ativa",
  pending: "Pendente",
  suspended: "Suspensa",
  deleted: "Excluída",
};

const STATUS_STYLES: Record<string, string> = {
  active: "bg-success-bg text-success",
  pending: "bg-warning-bg text-warning",
  suspended: "bg-error/10 text-error",
  deleted: "bg-surface-container-highest text-on-surface-variant",
};

const HEALTH_STYLES: Record<HealthBand, string> = {
  healthy: "bg-success-bg text-success",
  attention: "bg-warning-bg text-warning",
  risk: "bg-error/10 text-error",
};

function formatDate(iso: string): string {
  return formatBrasilia(iso, "date");
}

/** Único próximo status válido a partir do atual (espelha a máquina de estados de `public.update_tenant_status`) — `null` quando não há ação disponível (ex.: `deleted`). */
function nextStatusFor(status: string): { next: TenantNextStatus; label: string; done: string } | null {
  if (status === "pending") return { next: "active", label: "Ativar", done: "ativada" };
  if (status === "active") return { next: "suspended", label: "Suspender", done: "suspensa" };
  if (status === "suspended") return { next: "active", label: "Reativar", done: "reativada" };
  return null;
}

const MENU_ITEM =
  "flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 font-body text-body-md text-on-surface outline-none data-[focused]:bg-surface-container-highest";

/**
 * Etapa 18 — linha da listagem `/master/lojas`. `canManage` só é `true` para
 * MASTER (nunca SUPPORT_AGENT, que só visualiza) — decidido pela página,
 * nunca por este componente.
 *
 * JON-222 etapa 8 (referência shadcn/21st.dev) — "Abrir loja" é a ação em
 * destaque (o detalhe, onde o MASTER administra a loja); ver a vitrine e
 * mudar o status ficam no menu secundário. O status continua pedindo
 * confirmação e, ao fechar, o foco volta ao botão do menu.
 */
export function TenantRow({ tenant, canManage, detailHref, showMrr = false }: { tenant: MasterTenantRow; canManage: boolean; detailHref?: string; showMrr?: boolean }) {
  const action = nextStatusFor(tenant.status);
  const href = detailHref ?? `/master/lojas/${tenant.id}`;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const router = useRouter();
  const locked = Boolean(tenant.accessLockedUntil);
  const menuButton = useRef<HTMLButtonElement>(null);
  const trialLabel =
    tenant.trialStatus === "active"
      ? `Trial até ${tenant.trialEndsAt ? formatDate(tenant.trialEndsAt) : "—"}`
      : tenant.trialStatus === "converted"
        ? "Trial convertido"
        : tenant.trialStatus === "expired"
          ? `Trial vencido em ${tenant.trialEndsAt ? formatDate(tenant.trialEndsAt) : "—"}`
          : "Sem trial";

  return (
    <div
      className="grid scroll-mt-24 grid-cols-12 items-center gap-4 px-6 py-4 transition-colors hover:bg-surface-container-low"
      data-testid="master-tenant-row"
      id={tenantRowAnchor(tenant.id)}
    >
      <div className="col-span-12 sm:col-span-3">
        <Link className="font-body text-body-md font-medium text-on-surface hover:text-tertiary" data-row-link href={href}>
          {tenant.name}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-body text-body-sm text-on-surface-variant">
          <span
            className={`rounded-full px-2 py-0.5 font-label text-label-sm ${STATUS_STYLES[tenant.status] ?? "bg-surface-container-highest text-on-surface-variant"}`}
            data-testid="master-row-status-badge"
          >
            {STATUS_LABELS[tenant.status] ?? tenant.status}
          </span>
          <span>
            {segmentLabel(tenant.segment)} · criada em {formatDate(tenant.createdAt)}
          </span>
        </div>
      </div>

      <div className="col-span-12 sm:col-span-2">
        <div className="font-body text-body-sm text-on-surface">{tenant.ownerName ?? "—"}</div>
        <div className="break-all font-body text-body-sm text-on-surface-variant">{tenant.ownerEmail ?? "—"}</div>
        {locked ? (
          <span className="mt-1 inline-block rounded-full bg-warning-bg px-2 py-1 font-label text-label-sm text-warning" data-testid="master-row-locked">
            Acesso bloqueado até {formatBrasilia(tenant.accessLockedUntil!, "dateTime")}
          </span>
        ) : null}
      </div>

      <div className="col-span-6 sm:col-span-2">
        <div className="font-body text-body-sm text-on-surface">{tenant.planName ?? "Sem plano"}</div>
        <div className={`font-body text-body-sm ${tenant.trialStatus === "expired" ? "text-warning" : "text-on-surface-variant"}`} data-testid="master-row-trial">
          {trialLabel}
        </div>
      </div>

      {showMrr ? (
        <div className="col-span-6 font-body text-body-sm tabular-nums text-on-surface sm:col-span-1 sm:text-right" data-testid="master-row-mrr">
          <span className="font-label text-label-sm text-on-surface-variant sm:hidden">MRR </span>
          {tenant.mrrCents === null ? <span className="text-on-surface-variant">—</span> : BRL.format(tenant.mrrCents / 100)}
        </div>
      ) : null}

      <div className="col-span-12 sm:col-span-2" data-testid="master-row-health">
        {tenant.health ? (
          <>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-label text-label-sm ${HEALTH_STYLES[tenant.health.band]}`} data-band={tenant.health.band} data-testid="master-row-health-band">
              {HEALTH_BAND_LABELS[tenant.health.band]} · {tenant.health.score}
            </span>
            <div className="mt-1 font-body text-body-sm text-on-surface-variant" data-testid="master-row-health-reason">
              {tenant.health.mainReason ?? "Sem sinal de alerta"}
            </div>
          </>
        ) : (
          <span className="font-body text-body-sm text-on-surface-variant">Sem dado</span>
        )}
      </div>

      <div className="col-span-12 flex flex-wrap items-center justify-end gap-2 sm:col-span-2">
        <Link
          aria-label={`Abrir loja ${tenant.name}`}
          className="inline-flex min-h-11 items-center rounded-lg bg-tertiary px-4 font-label text-label-md text-on-tertiary transition-colors hover:bg-tertiary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tertiary"
          data-testid="master-row-open"
          href={href}
        >
          Abrir loja
        </Link>
        <MenuTrigger>
          <Button
            aria-label={`Mais ações para ${tenant.name}`}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-outline-variant/50 text-on-surface-variant outline-none transition-colors hover:text-on-surface data-[focus-visible]:outline data-[focus-visible]:outline-2 data-[focus-visible]:outline-tertiary"
            data-testid="master-row-menu"
            ref={menuButton}
          >
            <Icon name="more_vert" size={20} />
          </Button>
          <Popover className="min-w-52 rounded-xl border border-surface-container-highest bg-surface-container-low p-1 shadow-lg" placement="bottom end">
            <Menu
              aria-label={`Ações de ${tenant.name}`}
              className="outline-none"
              onAction={(key) => {
                if (key === "status") setConfirmOpen(true);
                if (key === "unlock") setUnlockOpen(true);
              }}
            >
              <MenuItem className={MENU_ITEM} href={`/loja/${tenant.slug}`} id="storefront" rel="noopener noreferrer" target="_blank">
                Ver vitrine
                <Icon name="open_in_new" size={16} className="text-on-surface-variant" />
              </MenuItem>
              {canManage && action ? (
                <MenuItem className={`${MENU_ITEM} ${action.next === "suspended" ? "text-error" : ""}`} data-testid="master-row-status" id="status">
                  {action.label} loja
                </MenuItem>
              ) : null}
              {canManage && locked ? (
                <MenuItem className={MENU_ITEM} data-testid="master-row-unlock" id="unlock">
                  Desbloquear acesso
                </MenuItem>
              ) : null}
            </Menu>
          </Popover>
        </MenuTrigger>
        {canManage && locked ? (
          <ConfirmDialog
            confirmLabel="Desbloquear"
            description={`O acesso do proprietário de "${tenant.name}" volta agora e a contagem de tentativas erradas zera. Isso fica registrado.`}
            onClose={() => setUnlockOpen(false)}
            onConfirm={() => unlockTenantOwnerAction(tenant.id)}
            onConfirmed={() => router.refresh()}
            open={unlockOpen}
            returnFocus={() => menuButton.current}
            successMessage="Acesso desbloqueado."
            title="Desbloquear acesso"
          />
        ) : null}
        {canManage && action ? (
          <ConfirmDialog
            confirmLabel={action.label}
            description={`Tem certeza que deseja ${action.label.toLowerCase()} a loja "${tenant.name}"?`}
            onClose={() => setConfirmOpen(false)}
            onConfirm={() => updateTenantStatusAction(tenant.id, action.next)}
            open={confirmOpen}
            returnFocus={() => menuButton.current}
            successMessage={`Loja "${tenant.name}" ${action.done}.`}
            title={`${action.label} loja`}
          />
        ) : null}
      </div>
    </div>
  );
}
