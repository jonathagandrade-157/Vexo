import dynamic from "next/dynamic";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Menu,
  Minus,
  Plus,
  RefreshCw,
  X,
  type LucideIcon,
} from "lucide-react";

/**
 * JON-266 D (pendência b) — ícones da vitrine em dois níveis, para o JS da loja não carregar o mapa completo (~140 ícones).
 *
 * - Nível 1 (aqui, estático): os ícones da casca da loja (menu, fechar, estados de botão, setas). Entram em toda página da loja.
 * - Nível 2 (`icon-store.tsx`, carregado sob demanda): os demais ícones da vitrine (carrinho, checkout, cartão do produto…). O
 *   chunk só vem junto na página que de fato renderiza um deles; `/meus-pedidos`, por exemplo, não paga por eles.
 * - Nome fora dos dois níveis cai no mapa completo (`icon.tsx`, também sob demanda) — na prática, só no painel.
 * O teste `icon-core-guard` falha se a vitrine voltar a importar o mapa completo ou usar um nome que não esteja nos dois níveis.
 */
export const CORE_ICONS: Record<string, LucideIcon> = {
  add: Plus,
  check: Check,
  check_circle: CheckCircle2,
  chevron_left: ChevronLeft,
  chevron_right: ChevronRight,
  close: X,
  error: AlertCircle,
  expand_more: ChevronDown,
  menu: Menu,
  progress_activity: Loader2,
  remove: Minus,
  replay: RefreshCw,
};

const StoreIcon = dynamic(() => import("./icon-store").then((mod) => mod.StoreIcon), { ssr: true });

export function hasCoreIcon(name: string): boolean {
  return name in CORE_ICONS;
}

/** Mesmo contrato de `Icon`; nome fora do nível 1 cai no nível 2 (sob demanda). */
export function IconCore({
  name,
  size = 20,
  className,
  label,
  spin = false,
}: {
  name: string;
  size?: number;
  className?: string;
  label?: string;
  spin?: boolean;
}) {
  const Cmp = CORE_ICONS[name];
  if (!Cmp) return <StoreIcon className={className} label={label} name={name} size={size} spin={spin} />;
  return (
    <Cmp
      absoluteStrokeWidth
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={[spin ? "animate-spin motion-reduce:animate-none" : "", "shrink-0", className ?? ""].filter(Boolean).join(" ")}
      role={label ? "img" : undefined}
      size={size}
      strokeWidth={1.75}
    />
  );
}
