"use client";

import { useEffect, useState, type ReactNode } from "react";

import { ButtonIcon } from "./button";

export type Phase = "ready" | "working" | "success" | "failed";

/** Quanto tempo "Salvo" fica no botão depois da confirmação do servidor. */
export const SUCCESS_MS = 2000;

/**
 * Rótulos dos estados empilhados na mesma célula: só o atual aparece (e conta
 * para o nome acessível), os outros guardam a largura. Serve também para
 * botões de ação sem formulário (`useTransition`).
 */
export function PhaseLabels({
  phase,
  phases = ["ready", "working"],
  icon,
  children,
  pendingLabel = "Salvando…",
  successLabel = "Salvo",
  failedLabel = "Tentar de novo",
}: {
  phase: Phase;
  phases?: Phase[];
  icon?: string;
  children: ReactNode;
  pendingLabel?: string;
  successLabel?: string;
  failedLabel?: string;
}) {
  const labels: Record<Phase, ReactNode> = {
    ready: (
      <>
        {icon ? <ButtonIcon name={icon} /> : null}
        {children}
      </>
    ),
    working: (
      <>
        {/* Só gira no estado trabalhando: escondido, não deixa animação infinita rodando. */}
        <span
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 rounded-full border-2 border-current border-r-transparent ${phase === "working" ? "animate-spin motion-reduce:animate-none" : ""}`}
          data-spinner=""
        />
        {pendingLabel}
      </>
    ),
    success: (
      <>
        <ButtonIcon name="check" />
        {successLabel}
      </>
    ),
    failed: (
      <>
        <ButtonIcon name="refresh" />
        {failedLabel}
      </>
    ),
  };
  return (
    <span className="inline-grid">
      {phases.map((key) => (
        <span
          aria-hidden={key === phase ? undefined : true}
          className={`col-start-1 row-start-1 inline-flex items-center justify-center gap-2 ${key === phase ? "" : "invisible"}`}
          key={key}
        >
          {labels[key]}
        </span>
      ))}
    </span>
  );
}

/**
 * Estado do botão para ações sem formulário nativo (`useTransition`):
 * trabalhando enquanto `pending`; "salvo" por ~2 s quando `outcome` (o objeto
 * da resposta do servidor, novo a cada resposta) veio com `ok`; falhou até a
 * próxima resposta.
 */
export function useActionPhase(pending: boolean, outcome: object | null, ok: boolean): Phase {
  const [expired, setExpired] = useState<object | null>(null);
  const phase: Phase = pending ? "working" : outcome === null ? "ready" : !ok ? "failed" : expired === outcome ? "ready" : "success";
  useEffect(() => {
    if (phase !== "success" || outcome === null) return;
    const timer = setTimeout(() => setExpired(outcome), SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [phase, outcome]);
  return phase;
}

/** Texto para a região `role="status"` de um botão de ação. */
export function phaseAnnouncement(phase: Phase, labels: { pending: string; success: string; failed?: string }): string {
  if (phase === "working") return labels.pending;
  if (phase === "success") return labels.success;
  if (phase === "failed") return labels.failed ?? "Não deu certo. Confira o aviso e tente de novo.";
  return "";
}
