import { Icon } from "@/components/ui/icon";

/**
 * Estado vazio de uma lista que EXISTE e está implementada (nenhuma
 * categoria/produto cadastrado ainda) — distinto de `ComingSoon`
 * (Etapa 5), que é para seções que ainda NÃO existem.
 *
 * JON-265: painel de superfície com borda, ícone linear de 20 px num
 * quadrado de raio 12, título de módulo e uma única ação (a que vem em
 * `action`). Sem círculo decorativo, sem opacidade para "apagar" o ícone.
 */
export function PanelEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: string;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-5 rounded-panel border border-line bg-panel px-6 py-14 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-panel border border-line bg-raised text-fg-muted">
        <Icon name={icon} size={20} />
      </div>
      <div className="flex max-w-md flex-col gap-1.5">
        <h2 className="font-headline text-headline-sm text-fg">{title}</h2>
        <p className="font-body text-body-md text-fg-muted">{description}</p>
      </div>
      {action}
    </div>
  );
}
