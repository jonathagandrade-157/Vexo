import { FirstStepsTicket } from "@/components/painel/first-steps";
import { HomeStockQueue, HomeStockQueueError } from "@/components/painel/home-stock-queue";
import { PanelTasksBlock } from "@/components/painel/panel-tasks";
import type { FirstStepsView } from "@/features/painel/first-steps-logic";
import type { PanelTasks } from "@/features/painel/panel-tasks-logic";
import type { StockQueue } from "@/features/painel/stock-queue-logic";
import type { SalesChannel } from "@/lib/sales-channels/types";

/**
 * "O que fazer agora" do início do painel (JON-247). Espera a leitura do
 * saldo dos canais (a página já mostrou o resto): enquanto isso aparece o
 * esqueleto abaixo. Loja nova: primeiros passos. Loja operando: pedidos do
 * dia e divergências de saldo na mesma lista. Nada pendente: uma frase.
 */
export async function HomeNow({
  tasks,
  steps,
  queuePromise,
  channel,
  tenantId,
  storeLink,
}: {
  tasks: PanelTasks;
  steps: FirstStepsView;
  queuePromise: Promise<StockQueue>;
  channel: SalesChannel | null;
  tenantId: string;
  storeLink: string;
}) {
  const queue = await queuePromise.catch((): StockQueue => ({ status: "error" }));
  const stock =
    queue.status === "error" ? (
      <HomeStockQueueError />
    ) : queue.status === "ok" && queue.lines.length > 0 ? (
      <HomeStockQueue channel={channel} queue={queue} />
    ) : null;
  const first = steps.kind === "hidden" ? null : <FirstStepsTicket storeLink={storeLink} tenantId={tenantId} view={steps} />;
  return <PanelTasksBlock after={stock} before={first} tasks={tasks} />;
}

export function HomeNowSkeleton() {
  return (
    <section aria-busy="true" aria-label="Carregando o que fazer agora" className="flex flex-col gap-3" data-testid="home-now-loading">
      <div className="h-7 w-48 motion-safe:animate-pulse rounded bg-surface-container-high" />
      <div className="h-24 motion-safe:animate-pulse rounded-sm border-2 border-dashed border-outline-variant bg-surface-container-lowest" />
    </section>
  );
}
