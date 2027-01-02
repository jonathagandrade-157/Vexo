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

/**
 * Esqueleto com a forma do bloco real (título + linhas de 48 px, mesmos espaçamentos: 28 + 16 + 3×48 + 2×8 = 204 px),
 * para a troca pelo conteúdo deslocar o que vem abaixo o mínimo possível (CLS). A altura real varia com o que a loja
 * tem a fazer; três linhas é o caso mais comum.
 */
export function HomeNowSkeleton() {
  return (
    <section aria-busy="true" aria-label="Carregando o que fazer agora" className="flex flex-col gap-4" data-testid="home-now-loading">
      <div className="h-7 w-48 motion-safe:animate-pulse rounded bg-surface-container-high" />
      <div className="flex flex-col gap-2">
        {[0, 1, 2].map((row) => (
          <div className="h-12 motion-safe:animate-pulse rounded-panel border border-line bg-panel" key={row} />
        ))}
      </div>
    </section>
  );
}
