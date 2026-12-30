"use client";

import { Icon } from "@/components/ui/icon";


/** Error boundary padrão do Next.js (App Router) para `/painel/pedidos` e `/painel/pedidos/[id]` — nunca expõe `error.message` bruto ao lojista (pode conter detalhe interno). */
export default function PedidosError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 rounded-panel border border-critical/40 bg-critical-bg px-6 py-16 text-center">
      <Icon name="error" size={24} className="text-critical" />
      <div className="flex max-w-md flex-col gap-1">
        <h2 className="font-headline text-headline-sm text-on-surface">Não foi possível carregar os pedidos</h2>
        <p className="font-body text-body-md text-on-surface-variant">Tente novamente em instantes.</p>
      </div>
      <button
        className="rounded-lg border border-line px-5 py-2.5 font-label text-label-md text-on-surface-variant transition-colors hover:border-fg-muted"
        onClick={reset}
        type="button"
      >
        Tentar novamente
      </button>
    </div>
  );
}
