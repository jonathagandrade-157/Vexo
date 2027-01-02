import { paidAfterCancelSummary, PAID_AFTER_CANCEL_HREF } from "@/features/orders/paid-after-cancel";
import { AWAITING_STORE_PAYMENT_ALERT, READY_TO_PREPARE_ALERT } from "@/features/orders/order-alerts";
import { OUT_OF_STOCK_HREF } from "@/features/products/out-of-stock";

/**
 * JON-222 visual 5 F — "Para fazer agora" no início do painel. Cada tarefa
 * leva para a lista filtrada cujo total é o número mostrado. `count: null`
 * = a leitura falhou: a tela diz que não carregou, nunca mostra zero.
 */
export const PANEL_TASK_KEYS = ["paid_after_cancel", "confirm_payment", "prepare", "ship", "pickup", "out_of_stock"] as const;
export type PanelTaskKey = (typeof PANEL_TASK_KEYS)[number];

export interface PanelTask {
  key: PanelTaskKey;
  count: number | null;
}

export interface PanelTasks {
  /** `false` = a loja nunca recebeu pedido (o bloco não aparece); `null` = sem acesso a pedidos ou leitura falhou. */
  hasOrders: boolean | null;
  /** Só as tarefas que a função da pessoa pode ver. */
  tasks: PanelTask[];
  /** Pedidos de sempre (site); `null` = sem acesso ou leitura falhou. Alimenta os primeiros passos. */
  orderTotal?: number | null;
  /** Produtos ativos sem estoque; `null` = sem acesso ou leitura falhou. */
  activeWithoutStock?: number | null;
}

interface TaskCopy {
  href: string;
  title: (count: number) => string;
  failed: string;
  alert?: true;
}

export const PANEL_TASK_COPY: Record<PanelTaskKey, TaskCopy> = {
  paid_after_cancel: {
    href: PAID_AFTER_CANCEL_HREF,
    title: (n) => `${paidAfterCancelSummary(n)}: devolva o valor ou combine com o cliente`,
    failed: "Pedidos cancelados com pagamento",
    alert: true,
  },
  confirm_payment: {
    href: `/painel/pedidos?alerta=${AWAITING_STORE_PAYMENT_ALERT}`,
    title: (n) => (n === 1 ? "1 pagamento para confirmar" : `${n} pagamentos para confirmar`),
    failed: "Pagamentos para confirmar",
  },
  prepare: {
    href: `/painel/pedidos?alerta=${READY_TO_PREPARE_ALERT}`,
    title: (n) => (n === 1 ? "1 pedido pago para preparar" : `${n} pedidos pagos para preparar`),
    failed: "Pedidos pagos para preparar",
  },
  ship: {
    href: "/painel/expedicao?etapa=despachar",
    title: (n) => (n === 1 ? "1 pedido pronto para despachar" : `${n} pedidos prontos para despachar`),
    failed: "Pedidos prontos para despachar",
  },
  pickup: {
    href: "/painel/expedicao?etapa=retirada",
    title: (n) => (n === 1 ? "1 retirada esperando o cliente" : `${n} retiradas esperando o cliente`),
    failed: "Retiradas esperando o cliente",
  },
  out_of_stock: {
    href: OUT_OF_STOCK_HREF,
    title: (n) => (n === 1 ? "1 produto ativo sem estoque" : `${n} produtos ativos sem estoque`),
    failed: "Produtos ativos sem estoque",
  },
};

export type PanelTasksView =
  | { kind: "hidden" }
  | { kind: "done" }
  | { kind: "list"; items: Array<{ key: PanelTaskKey; href: string; text: string; failed: boolean; alert: boolean }> };

/** Só o que precisa de ação (> 0) ou o que não carregou; tudo zerado vira uma linha só. */
export function panelTasksView({ hasOrders, tasks }: PanelTasks): PanelTasksView {
  if (hasOrders === false || tasks.length === 0) return { kind: "hidden" };
  const items = PANEL_TASK_KEYS.flatMap((key) => {
    const task = tasks.find((t) => t.key === key);
    if (!task || task.count === 0) return [];
    const copy = PANEL_TASK_COPY[key];
    const failed = task.count === null;
    return [{ key, href: copy.href, text: failed ? `${copy.failed}: não deu para carregar` : copy.title(task.count!), failed, alert: Boolean(copy.alert) && !failed }];
  });
  return items.length === 0 ? { kind: "done" } : { kind: "list", items };
}
