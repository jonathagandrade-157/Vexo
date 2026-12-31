import { Icon } from "@/components/ui/icon";
/** Suspense boundary automática do Next.js para `/master/administradores` — mesmo padrão de `app/painel/pedidos/loading.tsx`. */
export default function AdministradoresLoading() {
  return (
    <div className="flex items-center justify-center py-24">
      <Icon name="progress_activity" size={32} spin className="text-on-surface-variant" />
    </div>
  );
}
