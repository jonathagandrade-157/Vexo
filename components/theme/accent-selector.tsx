"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import {
  ACCENT_PRESET_COPY,
  ACCENT_PRESET_IDS,
  DEFAULT_ACCENT,
  isHexColor,
  paletteForChoice,
  renderPreviewAccentCss,
  type AccentArea,
  type AccentChoice,
  type AccentPresetId,
} from "@/features/theme/accent";
import { saveAccent } from "./accent-storage";

const PREVIEW_STYLE_ID = "os-accent-preview";

/** Prévia ao vivo: uma regra CSS com mais especificidade que a paleta salva, só neste navegador e só até salvar ou sair. */
function applyPreview(choice: AccentChoice, storeColor: string | null) {
  let style = document.getElementById(PREVIEW_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = PREVIEW_STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = renderPreviewAccentCss(paletteForChoice(choice, storeColor));
}

function clearPreview() {
  document.getElementById(PREVIEW_STYLE_ID)?.remove();
}

function Swatch({ choice, storeColor }: { choice: AccentChoice; storeColor: string | null }) {
  const palette = paletteForChoice(choice, storeColor);
  return (
    <span aria-hidden="true" className="flex items-center gap-1">
      <span className="size-5 rounded-full border border-line" style={{ background: palette.light.accent }} />
      <span className="size-5 rounded-full border border-line" style={{ background: palette.dark.accent }} />
    </span>
  );
}

/**
 * Paleta de destaque (JON-266, parte J). Cada cartão é uma cor de destaque; escolher mostra a prévia na tela
 * inteira na hora e só SALVA quando a pessoa pede. Fundo e texto não mudam: só botão principal, item ativo do
 * menu, foco e links. A escolha vale para esta pessoa, neste navegador (cookie + cópia local), sem coluna no banco.
 * "Usar as cores da minha loja" (só no painel do lojista) deriva de `tenants.primary_color`.
 */
export function AccentSelector({ area, userId, current, storeColor, platformDefault = DEFAULT_ACCENT }: { area: AccentArea; userId: string; current: AccentChoice; storeColor: string | null; platformDefault?: AccentPresetId }) {
  const router = useRouter();
  const [saved, setSaved] = useState<AccentChoice>(current);
  const [selected, setSelected] = useState<AccentChoice>(current);
  const [isPending, startTransition] = useTransition();
  const storeAvailable = area === "painel" && isHexColor(storeColor);
  const dirty = selected !== saved;

  // Sair da tela sem salvar descarta a prévia.
  useEffect(() => clearPreview, []);

  // O servidor pode redesenhar com outra paleta sem a pessoa ter escolhido (ex.: o MASTER mudou o padrão desta área):
  // o seletor acompanha, a menos que haja uma prévia ainda não salva.
  const lastCurrent = useRef(current);
  useEffect(() => {
    if (lastCurrent.current === current) return;
    lastCurrent.current = current;
    setSaved(current);
    setSelected((previous) => (previous === saved ? current : previous));
  }, [current, saved]);

  const preview = (choice: AccentChoice) => {
    setSelected(choice);
    if (choice === saved) clearPreview();
    else applyPreview(choice, storeColor);
  };

  const discard = () => preview(saved);

  const save = () => {
    saveAccent(area, userId, selected);
    setSaved(selected);
    // A prévia fica até o servidor redesenhar com o cookie novo: sem quadro intermediário na cor antiga.
    startTransition(() => {
      router.refresh();
    });
  };

  useEffect(() => {
    if (!isPending && selected === saved) clearPreview();
  }, [isPending, selected, saved]);

  const options: AccentChoice[] = [...ACCENT_PRESET_IDS, ...(area === "painel" ? (["store"] as const) : [])];
  const storePalette = storeAvailable ? paletteForChoice("store", storeColor) : null;

  return (
    <section aria-labelledby="accent-heading" className="flex flex-col gap-4" data-testid="accent-selector">
      <div>
        <h2 className="font-headline text-headline-sm text-on-surface" id="accent-heading">
          Cor de destaque
        </h2>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">
          Muda só a cor do botão principal, do item ativo do menu, do foco e dos links. O fundo e o texto continuam branco e preto.
        </p>
      </div>
      <fieldset className="flex flex-col gap-3">
        <legend className="sr-only">Cor de destaque</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {options.map((choice) => {
            const isStore = choice === "store";
            const disabled = isStore && !storeAvailable;
            const checked = selected === choice;
            const copy = isStore ? { name: "Usar as cores da minha loja", description: "Deriva da cor principal da sua loja." } : ACCENT_PRESET_COPY[choice];
            return (
              <label
                className={`flex flex-col gap-2 rounded-panel border p-4 transition-colors duration-(--dur-state) has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus ${
                  disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"
                } ${checked ? "border-nav-active-fg bg-nav-active-bg" : "border-line hover:border-fg-muted"}`}
                data-testid={`accent-option-${choice}`}
                key={choice}
              >
                <input
                  checked={checked}
                  className="sr-only"
                  disabled={disabled}
                  name="cor-de-destaque"
                  onChange={() => preview(choice)}
                  type="radio"
                  value={choice}
                />
                <span className="flex items-center justify-between gap-2">
                  <span className="font-label text-label-md font-semibold text-fg">{copy.name}</span>
                  {choice === platformDefault ? <span className="rounded-full border border-line bg-raised px-2 font-label text-label-sm font-medium text-fg-muted">Padrão</span> : null}
                </span>
                <Swatch choice={choice} storeColor={storeColor} />
                <span className="font-body text-body-sm text-fg-muted">{copy.description}</span>
                {isStore && disabled ? (
                  <span className="font-body text-body-sm text-fg-muted">
                    Defina a cor principal em{" "}
                    <Link className="text-primary underline underline-offset-2" href="/painel/configuracoes/aparencia">
                      Aparência da loja
                    </Link>
                    .
                  </span>
                ) : null}
                {isStore && storePalette?.adjusted ? (
                  <span className="font-body text-body-sm text-fg-muted" data-testid="accent-store-note">
                    Ajustamos o tom da cor da sua loja para ela ficar legível (contraste mínimo AA) no painel.
                  </span>
                ) : null}
              </label>
            );
          })}
        </div>
      </fieldset>

      <div aria-hidden="true" className="flex flex-wrap items-center gap-3 rounded-panel border border-line bg-panel p-4" data-testid="accent-sample">
        <span className="rounded-button bg-accent px-4 py-2 font-label text-label-md font-semibold text-on-accent">Botão principal</span>
        <span className="rounded-field bg-nav-active-bg px-3 py-2 font-label text-label-md font-semibold text-nav-active-fg">Item ativo</span>
        <span className="font-label text-label-md font-semibold text-primary underline underline-offset-2">Link</span>
        <span className="rounded-field border-2 border-focus px-3 py-1.5 font-label text-label-md text-fg">Foco</span>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          className="os-press rounded-button bg-accent px-4 py-2 font-label text-label-md font-semibold text-on-accent transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          data-testid="accent-save"
          disabled={!dirty || isPending}
          onClick={save}
          type="button"
        >
          Salvar cor
        </button>
        <button
          className="os-press rounded-button border border-line px-4 py-2 font-label text-label-md font-semibold text-fg transition-colors hover:border-fg-muted disabled:cursor-not-allowed disabled:opacity-50"
          data-testid="accent-discard"
          disabled={!dirty || isPending}
          onClick={discard}
          type="button"
        >
          Descartar
        </button>
        <p aria-live="polite" className="font-body text-body-sm text-fg-muted" role="status">
          {dirty ? "Prévia: ainda não salvou." : "A escolha vale só para você e fica guardada neste navegador."}
        </p>
      </div>
    </section>
  );
}
