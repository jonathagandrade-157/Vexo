import { Icon } from "@/components/ui/icon";

/** Suspense boundary automática do Next.js para `/painel/pedidos/[id]` (a lista tem o esqueleto próprio, um nível acima) — mesmo spinner já usado em product-image-uploader.tsx, não um padrão visual novo. */
export default function PedidosLoading() {
  return (
    <div className="flex items-center justify-center py-24">
      <Icon name="progress_activity" size={24} className="animate-spin text-on-surface-variant" />
    </div>
  );
}
