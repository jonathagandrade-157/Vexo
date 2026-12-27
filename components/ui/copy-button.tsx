"use client";

import { useEffect, useState } from "react";

import { ButtonIcon, buttonClassName, type ButtonStyle } from "./button";

/** Escreve na área de transferência; `false` quando o navegador não deixa (sem API, sem permissão, página sem foco). */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * JON-222 visual 6, parte 1 — um só botão de copiar (cupom, domínio, Pix,
 * rastreio, link da loja).
 *
 * - "Copiado" com check por ~2 s, anunciado em `role="status"`.
 * - Navegador bloqueou: aviso visível (e lido) pedindo para copiar à mão.
 *   Quem usa o botão mantém o texto visível e selecionável por perto, então
 *   sem JavaScript dá para copiar do mesmo jeito.
 * - A largura não pula entre "Copiar…" e "Copiado".
 */
export function CopyButton({
  value,
  label = "Copiar",
  copiedLabel = "Copiado",
  copiedAnnouncement,
  failedNotice = "Não deu para copiar. Selecione o texto e copie.",
  showNotice = true,
  onResult,
  disabled = false,
  "data-testid": testId,
  noticeTestId,
  variant = "secondary",
  ...style
}: ButtonStyle & {
  value: string;
  label?: string;
  copiedLabel?: string;
  /** O que o leitor de tela ouve ao copiar (padrão: `copiedLabel`). */
  copiedAnnouncement?: string;
  failedNotice?: string;
  /** `false`: quem usa mostra o próprio aviso (via `onResult`). */
  showNotice?: boolean;
  onResult?: (ok: boolean) => void;
  disabled?: boolean;
  "data-testid"?: string;
  noticeTestId?: string;
}) {
  const [state, setState] = useState<"idle" | "ok" | "manual">("idle");

  useEffect(() => {
    if (state !== "ok") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        className={buttonClassName({ variant, ...style })}
        data-state={state}
        data-testid={testId}
        disabled={disabled || !value}
        onClick={async () => {
          const ok = await writeClipboard(value);
          setState(ok ? "ok" : "manual");
          onResult?.(ok);
        }}
        type="button"
      >
        <span className="inline-grid">
          <span aria-hidden={state === "ok" ? true : undefined} className={`col-start-1 row-start-1 inline-flex items-center justify-center gap-2 ${state === "ok" ? "invisible" : ""}`}>
            <ButtonIcon name="content_copy" />
            {label}
          </span>
          <span aria-hidden={state === "ok" ? undefined : true} className={`col-start-1 row-start-1 inline-flex items-center justify-center gap-2 ${state === "ok" ? "" : "invisible"}`}>
            <ButtonIcon name="check" />
            {copiedLabel}
          </span>
        </span>
      </button>
      <span aria-live="polite" className="sr-only" role="status">
        {state === "ok" ? (copiedAnnouncement ?? copiedLabel) : ""}
      </span>
      {showNotice ? (
        <span aria-live="polite" className="font-body text-body-sm text-error" data-testid={noticeTestId} role="status">
          {state === "manual" ? failedNotice : ""}
        </span>
      ) : null}
    </span>
  );
}
