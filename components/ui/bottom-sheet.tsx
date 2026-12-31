"use client";

import type { ReactNode } from "react";
import { Drawer } from "vaul";

/**
 * JON-266 (parte B) — gaveta de baixo (vaul, MIT). Arrasta com o dedo e solta pela velocidade (comportamento do vaul);
 * fecha com Esc, toque no fundo ou arrastando para baixo. Tempo e curva vêm dos tokens (ver `[data-vaul-*]` em
 * globals.css: 200 ms para abrir, 120 ms para fechar, nada de 500 ms). Carregada sob demanda por `LazyBottomSheet`.
 */
export default function BottomSheet({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Drawer.Root onOpenChange={onOpenChange} open={open}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Drawer.Content
          className="fixed inset-x-0 bottom-0 z-50 mt-24 flex max-h-[85dvh] flex-col rounded-t-dialog border border-b-0 border-outline-variant bg-surface text-on-surface outline-none"
          data-testid="bottom-sheet"
        >
          <div aria-hidden="true" className="mx-auto mt-3 h-1.5 w-12 shrink-0 rounded-full bg-outline-variant" />
          <div className="flex flex-col gap-1 px-margin-mobile pb-2 pt-4">
            <Drawer.Title className="font-headline text-title-lg text-on-surface">{title}</Drawer.Title>
            <Drawer.Description className="font-body text-body-sm text-on-surface-variant">{description}</Drawer.Description>
          </div>
          <div className="overflow-y-auto px-margin-mobile pb-[max(1.5rem,env(safe-area-inset-bottom))]">{children}</div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
