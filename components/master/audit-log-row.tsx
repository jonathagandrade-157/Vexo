"use client";

import { useState } from "react";

import type { AuditLogRow as AuditLogRowData } from "@/features/master/audit-data";
import { ACTION_LABELS, AUDIT_ACTOR_TYPE_LABELS as ACTOR_TYPE_LABELS } from "@/features/master/audit-labels";
import { formatBrasilia } from "@/lib/date/brasilia";

/**
 * D11.2 — rótulo legível para cada `action` (mesmo princípio de
 * `AUDIT_ACTION_LABELS` em `app/painel/pedidos/[id]/page.tsx`, aqui
 * estendido para cobrir toda a lista de `AUDIT_ACTIONS` em vez de só as 3
 * relevantes a pedidos). Uma ação sem entrada aqui ainda aparece — só sem
 * tradução (`action` bruto), nunca escondida.
 */

function formatDateTime(iso: string): string {
  return formatBrasilia(iso, "dateTimeSeconds");
}

/** Só leitura — nenhuma ação de editar/excluir existe neste componente nem em nenhum outro lugar da tela (prompt D11.2 §2/§4: `audit_logs` é append-only, esta interface é exclusivamente de consulta). */
export function AuditLogRow({ log }: { log: AuditLogRowData }) {
  const [expanded, setExpanded] = useState(false);
  const hasDetail = log.before !== null || log.after !== null || (log.metadata !== null && Object.keys((log.metadata as object) ?? {}).length > 0);

  return (
    <div className="border-b border-surface-container-highest/50 last:border-b-0">
      <button
        aria-expanded={expanded}
        className="grid w-full grid-cols-12 items-center gap-4 px-6 py-4 text-left transition-colors hover:bg-surface-container-low"
        onClick={() => setExpanded((v) => !v)}
        type="button"
      >
        <div className="col-span-12 sm:col-span-2">
          <div className="font-body text-body-sm text-on-surface">{formatDateTime(log.createdAt)}</div>
        </div>
        <div className="col-span-12 sm:col-span-3">
          <div className="font-body text-body-sm font-medium text-on-surface">{ACTION_LABELS[log.action] ?? log.action}</div>
          <div className="font-label text-label-sm text-on-surface-variant">{log.action}</div>
        </div>
        <div className="col-span-6 sm:col-span-2">
          <div className="font-body text-body-sm text-on-surface">{log.actorName ?? ACTOR_TYPE_LABELS[log.actorType] ?? log.actorType}</div>
          {log.actorEmail ? <div className="font-body text-body-sm text-on-surface-variant">{log.actorEmail}</div> : null}
        </div>
        <div className="col-span-6 sm:col-span-2">
          <div className="font-body text-body-sm text-on-surface">{log.tenantName ?? "—"}</div>
          {log.resourceType ? (
            <div className="font-body text-body-sm text-on-surface-variant">
              {log.resourceType}
              {log.resourceId ? ` · ${log.resourceId}` : ""}
            </div>
          ) : null}
        </div>
        <div className="col-span-12 sm:col-span-3">
          <div className="font-body text-body-sm text-on-surface-variant">{log.reason ?? "—"}</div>
        </div>
        <div className="col-span-12 flex justify-end sm:hidden">
          <span className="font-label text-label-sm text-tertiary">{expanded ? "Ocultar detalhe ▲" : "Ver detalhe ▼"}</span>
        </div>
      </button>

      {expanded ? (
        <div className="border-t border-surface-container-highest/50 bg-surface-container-lowest px-6 py-4">
          {!hasDetail ? (
            <p className="font-body text-body-sm text-on-surface-variant">Nenhum dado adicional registrado para este evento.</p>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {log.before !== null ? (
                <div>
                  <p className="mb-1 font-label text-label-sm text-on-surface-variant">Antes</p>
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-3 font-mono text-body-sm text-on-surface-variant">
                    {JSON.stringify(log.before, null, 2)}
                  </pre>
                </div>
              ) : null}
              {log.after !== null ? (
                <div>
                  <p className="mb-1 font-label text-label-sm text-on-surface-variant">Depois</p>
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-3 font-mono text-body-sm text-on-surface-variant">
                    {JSON.stringify(log.after, null, 2)}
                  </pre>
                </div>
              ) : null}
              {log.metadata !== null && Object.keys((log.metadata as object) ?? {}).length > 0 ? (
                <div>
                  <p className="mb-1 font-label text-label-sm text-on-surface-variant">Metadados</p>
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-3 font-mono text-body-sm text-on-surface-variant">
                    {JSON.stringify(log.metadata, null, 2)}
                  </pre>
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
