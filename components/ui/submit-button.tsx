"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

import { buttonClassName, type ButtonStyle } from "./button";
import { PhaseLabels, SUCCESS_MS, type Phase } from "./phase-labels";

/** Forma mínima do retorno das Server Actions do VEXO (`{ status: "idle" | "success" | "error", … }`). */
export type SubmitResult = { status: string } | null | undefined;

/**
 * JON-222 visual 6, parte 1 — botão de envio com estados.
 *
 * - pronto → trabalhando (spinner + `pendingLabel`) enquanto o formulário
 *   envia; desligado nesse tempo, então toque duplo não reenvia.
 * - salvo (check + `successLabel`, ~2 s) **só** quando `result` volta do
 *   servidor com `status: "success"` depois de um envio feito por este botão.
 *   Sem `result` (ação que redireciona, por exemplo) não há "salvo".
 * - falhou (`failedLabel`, padrão "Tentar de novo") quando `result` volta com
 *   `status: "error"`; vale até o próximo envio ou até a pessoa mexer no
 *   formulário (aí volta ao rótulo normal).
 * - a largura não pula: todos os rótulos ocupam a mesma célula e só o atual
 *   fica visível.
 * - cada mudança é anunciada numa região `role="status"`.
 * - com `prefers-reduced-motion`, o spinner não gira e o botão não encolhe.
 * - sem JavaScript é um `<button type="submit">` comum: o formulário envia.
 *
 * Com `name`/`value`, só o botão que enviou mostra os estados (formulário com
 * mais de um botão de envio).
 */
export function SubmitButton({
  children,
  pendingLabel = "Salvando…",
  successLabel = "Salvo",
  failedLabel = "Tentar de novo",
  failedAnnouncement = "Não deu certo. Confira o aviso e tente de novo.",
  result,
  icon,
  name,
  value,
  disabled = false,
  form,
  formAction,
  onClick,
  "data-testid": testId,
  ...style
}: ButtonStyle & {
  children: ReactNode;
  pendingLabel?: string;
  successLabel?: string;
  failedLabel?: string;
  failedAnnouncement?: string;
  /** Estado devolvido pela Server Action (`useActionState`). */
  result?: SubmitResult;
  /** Ícone (nome do `<Icon>`) do estado pronto (nunca o brilho de IA fora de recurso de IA). */
  icon?: string;
  name?: string;
  value?: string;
  disabled?: boolean;
  form?: string;
  formAction?: (formData: FormData) => void | Promise<void>;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  "data-testid"?: string;
}) {
  const status = useFormStatus();
  const mine = status.pending && (name === undefined || status.data?.get(name) === (value ?? ""));

  // Envio armado por um clique deste botão: o próximo `result` diferente é a resposta dele.
  const [armed, setArmed] = useState(false);
  const [lastResult, setLastResult] = useState(result);
  const [outcome, setOutcome] = useState<"success" | "failed" | null>(null);
  if (result !== lastResult) {
    setLastResult(result);
    if (armed) {
      setArmed(false);
      setOutcome(result?.status === "success" ? "success" : result?.status === "error" ? "failed" : null);
    }
  }

  // Mexeu no formulário depois da resposta: o botão volta ao rótulo normal (o aviso do erro continua no formulário).
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const owner = buttonRef.current?.form;
    if (!owner) return;
    const reset = () => setOutcome(null);
    owner.addEventListener("input", reset);
    return () => owner.removeEventListener("input", reset);
  }, []);

  useEffect(() => {
    if (outcome !== "success") return;
    const timer = setTimeout(() => setOutcome(null), SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [outcome, lastResult]);

  const phase: Phase = mine ? "working" : (outcome ?? "ready");

  const phases: Phase[] = result === undefined ? ["ready", "working"] : ["ready", "working", "success", "failed"];
  const announcement = phase === "working" ? pendingLabel : phase === "success" ? successLabel : phase === "failed" ? failedAnnouncement : "";

  return (
    <>
      <button
        aria-disabled={phase === "working" || undefined}
        className={buttonClassName(style)}
        data-phase={phase}
        data-testid={testId}
        disabled={disabled || status.pending}
        form={form}
        formAction={formAction}
        name={name}
        ref={buttonRef}
        onClick={(event) => {
          if (status.pending) {
            event.preventDefault();
            return;
          }
          onClick?.(event);
          if (event.defaultPrevented) return;
          setOutcome(null);
          setArmed(true);
        }}
        type="submit"
        value={value}
      >
        <PhaseLabels failedLabel={failedLabel} icon={icon} pendingLabel={pendingLabel} phase={phase} phases={phases} successLabel={successLabel}>
          {children}
        </PhaseLabels>
      </button>
      <span aria-live="polite" className="sr-only" role="status">
        {announcement}
      </span>
    </>
  );
}
