"use client";

import { useState, useTransition } from "react";

import { applyLogoSuggestedColorAction } from "@/features/settings/appearance-actions";
import { deriveAccentPalette } from "@/features/theme/accent";
import type { LogoColorResult } from "@/lib/color/logo-colors";

/**
 * J-3 — "Cor sugerida pelo logo". Mostra até 3 cores tiradas do logo que a pessoa acabou de escolher (a extração
 * roda no navegador; ver lib/color/logo-colors.ts). Nada é salvo sozinho: cada cor tem o botão "Usar esta cor", que
 * grava a cor principal da loja. A amostra mostra o tom que o PAINEL vai usar (mesma regra de contraste AA de "usar as
 * cores da minha loja"); a cor da vitrine é a que o logo tem, sem ajuste.
 */
export function LogoColorSuggestions({
  result,
  currentColor,
  canEdit,
  onApplied,
}: {
  result: LogoColorResult | null;
  currentColor: string;
  canEdit: boolean;
  onApplied: (color: string) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  if (!result) return null;

  const apply = (color: string) => {
    setMessage(null);
    startTransition(async () => {
      const response = await applyLogoSuggestedColorAction(color);
      if (response.status === "success" && response.color) {
        onApplied(response.color);
        setMessage({ kind: "ok", text: "Cor da loja atualizada." });
      } else setMessage({ kind: "error", text: response.message ?? "Não foi possível salvar a cor." });
    });
  };

  return (
    <div className="flex flex-col gap-3 rounded-panel border border-line bg-panel p-4" data-testid="logo-color-suggestions">
      <p className="font-label text-label-md font-semibold text-fg">Cor sugerida pelo seu logo</p>
      {result.status === "no-strong-color" ? (
        <p className="font-body text-body-sm text-fg-muted" data-testid="logo-color-none">
          Não encontramos uma cor marcante no logo (ele parece preto, branco ou cinza). Escolha uma cor abaixo.
        </p>
      ) : (
        <>
          <p className="font-body text-body-sm text-fg-muted">Escolha qual delas vira a cor da sua loja. Nada muda até você confirmar.</p>
          <ul className="flex flex-col gap-3">
            {result.colors.map((color) => {
              const palette = deriveAccentPalette(color);
              const isCurrent = color.toUpperCase() === currentColor.toUpperCase();
              return (
                <li className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-line p-3" data-testid="logo-color-option" key={color}>
                  <span className="flex min-w-0 flex-col gap-2">
                    <span className="flex items-center gap-2">
                      <span aria-hidden="true" className="size-8 rounded-full border border-line" style={{ background: color }} />
                      <span aria-hidden="true" className="size-8 rounded-full border border-line" style={{ background: palette.light.accent }} />
                      <span aria-hidden="true" className="size-8 rounded-full border border-line" style={{ background: palette.dark.accent }} />
                    </span>
                    <span className="font-body text-body-sm text-fg-muted">
                      {color} · as outras duas bolinhas são o tom no painel claro e no escuro
                      {palette.adjusted ? " (ajustamos o tom para ficar legível)" : ""}
                    </span>
                  </span>
                  <button
                    className="os-press min-h-11 shrink-0 rounded-button bg-accent px-4 py-2 font-label text-label-md font-semibold text-on-accent transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
                    data-testid="logo-color-use"
                    disabled={!canEdit || isPending || isCurrent}
                    onClick={() => apply(color)}
                    type="button"
                  >
                    {isCurrent ? "Cor atual da loja" : "Usar esta cor"}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {message ? (
        <p aria-live="polite" className={`font-body text-body-sm ${message.kind === "ok" ? "text-fg-muted" : "text-error"}`} data-testid="logo-color-message" role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
