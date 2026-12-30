export type StatusTone = "success" | "critical" | "neutral" | "warning" | "brand";

const TONE: Record<StatusTone, string> = {
  success: "bg-success-bg text-success",
  critical: "bg-critical-bg text-critical",
  neutral: "bg-neutral-bg text-neutral",
  warning: "bg-warning-bg text-warning",
  brand: "bg-nav-active-bg text-nav-active-fg",
};

/**
 * JON-265 — selo de status. Pílula só aqui. Cor nunca vai sozinha: o texto sempre diz o estado.
 * Sem caixa alta, sem emoji.
 */
export function StatusBadge({
  tone,
  children,
  badge,
  className,
}: {
  tone: StatusTone;
  children: React.ReactNode;
  /** Valor de `data-badge` (usado por testes e leitores de tela do painel). */
  badge?: string;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 font-label text-label-sm ${TONE[tone]} ${className ?? ""}`}
      data-badge={badge}
    >
      {children}
    </span>
  );
}
