import Link from "next/link";
import type { ReactNode } from "react";

import { panelTasksView, type PanelTasks } from "@/features/painel/panel-tasks-logic";

const ICONS = {
  paid_after_cancel: "warning",
  confirm_payment: "payments",
  prepare: "inventory_2",
  ship: "local_shipping",
  pickup: "storefront",
  out_of_stock: "production_quantity_limits",
} as const;

/**
 * "O que fazer agora": só o que pede ação, cada linha abre a lista com o mesmo
 * total. `before` e `after` são os outros pedidos do dia (primeiros passos da
 * loja nova, divergências de saldo dos canais): o título é um só e a frase de
 * "tudo em dia" só aparece quando nada pede ação, em lugar nenhum.
 */
export function PanelTasksBlock({ tasks, before, after }: { tasks: PanelTasks; before?: ReactNode; after?: ReactNode }) {
  const view = panelTasksView(tasks);
  const extra = Boolean(before || after);
  if (view.kind === "hidden" && !extra) return null;
  if (view.kind === "done" && !extra) {
    return (
      <p className="flex items-center gap-2 rounded-xl border border-surface-container-highest bg-surface-container-lowest px-4 py-3 font-body text-body-md text-on-surface-variant" data-testid="panel-tasks-done">
        <span aria-hidden="true" className="material-symbols-outlined text-[20px] text-primary">
          task_alt
        </span>
        Tudo em dia: nada esperando por você agora.
      </p>
    );
  }
  return (
    <section aria-labelledby="panel-tasks-title" className="flex flex-col gap-4" data-testid="panel-tasks">
      <h2 className="font-headline text-headline-sm font-semibold text-on-surface" id="panel-tasks-title">
        O que fazer agora
      </h2>
      {before}
      {view.kind === "list" ? (
        <ul className="flex flex-col gap-2">
          {view.items.map((item) => (
            <li key={item.key}>
              <Link
                className={`flex min-h-12 items-center gap-3 rounded-xl px-4 py-3 font-body text-body-md transition-colors ${
                  item.alert
                    ? "border-2 border-error/50 bg-error-container text-on-error-container"
                    : item.failed
                      ? "border border-outline-variant/50 bg-surface-container-lowest text-on-surface-variant"
                      : "border border-surface-container-highest bg-surface-container-lowest text-on-surface hover:border-primary/40"
                }`}
                data-failed={item.failed ? "true" : undefined}
                data-testid={`panel-task-${item.key}`}
                href={item.href}
              >
                <span aria-hidden="true" className={`material-symbols-outlined shrink-0 text-[20px] ${item.alert ? "" : "text-primary"}`}>
                  {item.failed ? "cloud_off" : ICONS[item.key]}
                </span>
                <span className="min-w-0 flex-1">{item.text}</span>
                <span aria-hidden="true" className="material-symbols-outlined shrink-0 text-[20px]">
                  chevron_right
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {after}
    </section>
  );
}
