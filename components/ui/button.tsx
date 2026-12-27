import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

/**
 * JON-222 visual 6, parte 1 — botão base do VEXO.
 *
 * - Variantes: principal (`primary`), secundário (`secondary`), discreto
 *   (`ghost`) e perigo (`danger`).
 * - Tamanhos: normal (`md`, 44 px) e pequeno (`sm`, 36 px visíveis; a área
 *   de toque continua com 44 px por um pseudo-elemento).
 * - Superfície: o painel usa os tokens do painel (claro e escuro); a loja usa
 *   a cor da própria loja (`--store-primary` e companhia, ver
 *   `features/storefront/theme`).
 * - Pressionado escurece e encolhe para .97; com `prefers-reduced-motion`
 *   não encolhe.
 *
 * Sem "use client": serve em componente de servidor. Os estados de envio
 * (trabalhando, salvo, falhou) ficam em `SubmitButton`, que usa esta base.
 */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm";
export type ButtonSurface = "panel" | "store";

const BASE =
  "relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-lg font-label transition-[filter,scale,background-color,border-color,color] duration-150 active:scale-[.97] active:brightness-90 motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100 disabled:active:brightness-100 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";

const SIZE: Record<ButtonSize, string> = {
  md: "min-h-11 px-5 text-label-md",
  // 36 px visíveis + 4 px acima e abaixo de área de toque = 44 px.
  sm: "min-h-9 px-3 text-label-sm before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']",
};

const SURFACE: Record<ButtonSurface, Record<ButtonVariant, string> & { focus: string }> = {
  panel: {
    focus: "focus-visible:outline-primary",
    primary: "bg-primary-container text-on-primary-container hover:brightness-110",
    secondary: "border border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container",
    ghost: "text-primary hover:bg-primary/10",
    danger: "bg-error text-on-error hover:brightness-110",
  },
  store: {
    focus: "focus-visible:outline-[var(--store-primary)]",
    primary: "bg-[var(--store-primary)] text-[var(--store-on-primary)] hover:brightness-95",
    secondary: "border border-outline-variant/60 text-on-surface hover:border-[var(--store-primary)]/60",
    ghost: "text-[var(--store-primary-text)] hover:underline",
    danger: "border border-error/50 text-error hover:bg-error/10",
  },
};

export interface ButtonStyle {
  variant?: ButtonVariant;
  size?: ButtonSize;
  surface?: ButtonSurface;
  fullWidth?: boolean;
  className?: string;
}

export function buttonClassName({ variant = "primary", size = "md", surface = "panel", fullWidth = false, className }: ButtonStyle = {}): string {
  const tone = SURFACE[surface];
  return [BASE, SIZE[size], tone.focus, tone[variant], fullWidth ? "w-full" : "", className ?? ""].filter(Boolean).join(" ");
}

/** Ícone Material Symbols decorativo, no tamanho do texto do botão. */
export function ButtonIcon({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="material-symbols-outlined text-[18px] leading-none">
      {name}
    </span>
  );
}

type CommonProps = ButtonStyle & { icon?: string; children: ReactNode };
type AsButton = CommonProps & Omit<ComponentProps<"button">, "className" | "children"> & { href?: undefined };
type AsLink = CommonProps & Omit<ComponentProps<typeof Link>, "className" | "children">;

/** `<button>` ou, com `href`, um link com a mesma aparência. Botão sem `type` vira `type="button"` (não envia formulário por acidente). */
export function Button(props: AsButton | AsLink) {
  const { variant, size, surface, fullWidth, className, icon, children, ...rest } = props;
  const classes = buttonClassName({ variant, size, surface, fullWidth, className });
  const content = (
    <>
      {icon ? <ButtonIcon name={icon} /> : null}
      {children}
    </>
  );
  if (rest.href !== undefined) {
    return (
      <Link {...(rest as Omit<AsLink, keyof CommonProps>)} className={classes}>
        {content}
      </Link>
    );
  }
  const buttonProps = rest as Omit<AsButton, keyof CommonProps>;
  return (
    <button type="button" {...buttonProps} className={classes}>
      {content}
    </button>
  );
}
