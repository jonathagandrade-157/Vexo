"use client";

import { Icon } from "@/components/ui/icon";

/** Falha real de leitura nunca vira "zero lojas": cai aqui. Não mostra a mensagem bruta do banco. */
export default function MasterMetricsError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 rounded-xl border border-error/30 bg-error-container/10 px-6 py-16 text-center" role="alert">
      <Icon name="error" size={32} className="text-error" />
      <div className="flex max-w-md flex-col gap-1">
        <h2 className="font-headline text-headline-sm text-on-surface">Não foi possível carregar as métricas</h2>
        <p className="font-body text-body-md text-on-surface-variant">Tente novamente em instantes. Se continuar, reduza o período.</p>
      </div>
      <button
        className="rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface-variant transition-colors hover:border-primary/50"
        onClick={reset}
        type="button"
      >
        Tentar novamente
      </button>
    </div>
  );
}
