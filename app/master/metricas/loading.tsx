import { Icon } from "@/components/ui/icon";

/** Enquanto o servidor monta as métricas (várias leituras em paralelo): mesmo padrão das outras telas do /master. */
export default function MetricasLoading() {
  return (
    <div className="flex items-center justify-center py-24">
      <Icon name="progress_activity" size={32} spin className="text-on-surface-variant" />
    </div>
  );
}
