import { Icon } from "@/components/ui/icon";
/** Suspense boundary automática do Next.js para `/painel/historico` — mesmo padrão de `app/master/auditoria/loading.tsx`, não um spinner novo. */
export default function HistoricoLoading() {
  return (
    <div className="flex items-center justify-center py-24">
      <Icon name="progress_activity" size={32} spin className="text-on-surface-variant" />
    </div>
  );
}
