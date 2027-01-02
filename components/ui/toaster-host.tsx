"use client";

import { Toaster } from "sonner";

/**
 * JON-266 (parte B) — aviso curto com ação (sonner, MIT). Visual pelos tokens do painel; tempo pelos tokens de movimento
 * (ver `[data-sonner-toast]` em globals.css). Fica no fim da tela, acima da barra de baixo do celular.
 */
export default function ToasterHost() {
  return (
    <Toaster
      closeButton={false}
      duration={8000}
      offset={{ bottom: 16 }}
      mobileOffset={{ bottom: 88 }}
      position="bottom-center"
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "flex w-[min(92vw,420px)] items-center justify-between gap-4 rounded-panel border border-line bg-raised px-4 py-3 text-fg shadow-lg",
          title: "font-label text-label-md text-fg",
          actionButton:
            "os-press inline-flex min-h-11 items-center rounded-button border border-line px-4 font-label text-label-md text-fg hover:bg-panel",
        },
      }}
      visibleToasts={3}
    />
  );
}
