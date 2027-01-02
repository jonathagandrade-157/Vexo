"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { DEFAULT_MENU_FORMAT, MENU_FORMATS, MENU_FORMAT_COPY, type MenuFormat } from "@/features/painel/menu-format";
import { saveMenuFormat } from "./menu-format-storage";

/** Miniatura de cada formato (só desenho, escondida de leitores de tela: o nome e a descrição dizem o mesmo). */
function Preview({ format }: { format: MenuFormat }) {
  const bar = "rounded-sm bg-line";
  const active = "rounded-sm bg-nav-active-bg";
  return (
    <div aria-hidden="true" className="relative h-24 w-full overflow-hidden rounded-field border border-line bg-background" data-testid={`preview-${format}`}>
      {format === "a" ? (
        <div className="absolute inset-y-0 left-0 flex w-1/3 flex-col gap-1.5 border-r border-line bg-sidebar p-2">
          <div className={`h-2 w-3/4 ${active}`} />
          <div className={`h-2 w-full ${bar}`} />
          <div className={`ml-2 h-1.5 w-2/3 ${bar}`} />
          <div className={`ml-2 h-1.5 w-1/2 ${bar}`} />
          <div className={`h-2 w-full ${bar}`} />
        </div>
      ) : null}
      {format === "b" ? (
        <>
          <div className="absolute inset-y-0 left-0 flex w-1/6 flex-col items-center gap-1.5 border-r border-line bg-sidebar py-2">
            <div className={`h-3 w-3 ${active}`} />
            <div className={`h-3 w-3 ${bar}`} />
            <div className={`h-3 w-3 ${bar}`} />
            <div className={`h-3 w-3 ${bar}`} />
          </div>
          <div className="absolute inset-y-0 left-1/6 flex w-1/4 flex-col gap-1.5 border-r border-line bg-sidebar p-2">
            <div className={`h-2 w-full ${active}`} />
            <div className="flex items-center gap-1">
              <div className={`h-2 flex-1 ${bar}`} />
              <div className="h-2 w-2 rounded-full bg-fg-muted" />
            </div>
            <div className={`h-2 w-full ${bar}`} />
          </div>
        </>
      ) : null}
      {format === "c" ? (
        <div className="absolute inset-x-0 top-0 flex flex-col gap-1.5 border-b border-line bg-sidebar px-2 pt-2">
          <div className="flex gap-1.5">
            <div className={`h-2 w-6 ${active}`} />
            <div className={`h-2 w-6 ${bar}`} />
            <div className={`h-2 w-6 ${bar}`} />
            <div className={`h-2 w-6 ${bar}`} />
          </div>
          <div className="flex gap-1.5 border-t border-line pt-1.5">
            <div className="h-1.5 w-8 rounded-sm bg-nav-active-fg" />
            <div className={`h-1.5 w-8 ${bar}`} />
            <div className={`h-1.5 w-8 ${bar}`} />
          </div>
        </div>
      ) : null}
      <div className={`absolute bottom-2 right-2 h-8 ${format === "a" ? "left-[38%]" : format === "b" ? "left-[46%]" : "left-2"} rounded-sm border border-line bg-raised`} />
    </div>
  );
}

/**
 * Configurações → Aparência do painel (JON-266 F2). Cada formato é um cartão com miniatura; a escolha vale na
 * hora (grava e recarrega o servidor) e fica neste navegador, para esta pessoa. O padrão (A) vem marcado.
 */
export function MenuFormatSelector({ userId, current }: { userId: string; current: MenuFormat }) {
  const router = useRouter();
  const [selected, setSelected] = useState<MenuFormat>(current);

  const choose = (format: MenuFormat) => {
    setSelected(format);
    saveMenuFormat(userId, format);
    router.refresh();
  };

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="sr-only">Formato do menu</legend>
      <div className="grid gap-3 md:grid-cols-3">
        {MENU_FORMATS.map((format) => {
          const checked = selected === format;
          return (
            <label
              className={`flex cursor-pointer flex-col gap-3 rounded-panel border p-4 transition-colors duration-(--dur-state) has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
                checked ? "border-nav-active-fg bg-nav-active-bg" : "border-line hover:border-fg-muted"
              }`}
              data-testid={`menu-format-${format}`}
              key={format}
            >
              <input checked={checked} className="sr-only" name="formato-do-menu" onChange={() => choose(format)} type="radio" value={format} />
              <Preview format={format} />
              <span className="flex items-center gap-2 font-label text-label-md font-semibold text-fg">
                {format.toUpperCase()} · {MENU_FORMAT_COPY[format].name}
                {format === DEFAULT_MENU_FORMAT ? <span className="rounded-full border border-line bg-raised px-2 font-label text-label-sm font-medium text-fg-muted">Padrão</span> : null}
              </span>
              <span className="font-body text-body-sm text-fg-muted">{MENU_FORMAT_COPY[format].description}</span>
            </label>
          );
        })}
      </div>
      <p className="font-body text-body-sm text-fg-muted">A escolha vale só para você e fica guardada neste navegador. No celular o menu é sempre a barra de baixo.</p>
    </fieldset>
  );
}
