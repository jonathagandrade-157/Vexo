import "server-only";

import { cache } from "react";

import { countOrders } from "@/features/orders/data";
import { AWAITING_STORE_PAYMENT_ALERT, READY_TO_PREPARE_ALERT } from "@/features/orders/order-alerts";
import { PAID_AFTER_CANCEL_ALERT } from "@/features/orders/paid-after-cancel";
import { loadFulfillmentQueue } from "@/features/fulfillment/fulfillment-data";
import { countActiveWithoutStock } from "@/features/products/catalog-cards";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import type { PanelTask, PanelTasks } from "./panel-tasks-logic";

/**
 * Uma leitura só para o início do painel (entra no Promise.all da página):
 * permissões e contagens saem juntas, sem espera em série. Cada número
 * vem da mesma função que monta a lista que o link abre.
 */
async function loadPanelTasks(tenantId: string, tenantActive: boolean): Promise<PanelTasks> {
  const supabase = await createSupabaseServerClient();
  const can = (key: string) =>
    supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: key }).then(({ data, error }) => (error ? null : Boolean(data)));
  const size = (result: Awaited<ReturnType<typeof loadFulfillmentQueue>>) => (result.status === "ok" ? result.entries.length : null);

  // As leituras seguem em paralelo com a checagem de permissão, mas só quem NÃO tem a permissão deixa de consultar: sem ela a consulta
  // volta 42501 (e o log de erro) para um número que a tela nem mostra. Permissão que não deu para ler (null) ainda consulta.
  const canOrdersRead = can("orders.view");
  const canFulfillmentRead = tenantActive ? can("fulfillment.operate") : Promise.resolve(false);
  const canProductsRead = can("products.view");
  const whenAllowed = <T,>(allowed: PromiseLike<boolean | null>, read: () => Promise<T | null>) =>
    allowed.then((ok) => (ok === false ? null : read()));

  const [canOrders, canFulfillment, canProducts, allOrders, confirm, prepare, paidAfterCancel, ship, pickup, outOfStock] = await Promise.all([
    canOrdersRead,
    canFulfillmentRead,
    canProductsRead,
    whenAllowed(canOrdersRead, () => countOrders(tenantId, {})),
    whenAllowed(canOrdersRead, () => countOrders(tenantId, { alert: AWAITING_STORE_PAYMENT_ALERT })),
    whenAllowed(canOrdersRead, () => countOrders(tenantId, { alert: READY_TO_PREPARE_ALERT })),
    whenAllowed(canOrdersRead, () => countOrders(tenantId, { alert: PAID_AFTER_CANCEL_ALERT })),
    // A fila exige loja ativa: fora disso a função recusa e o painel não oferece a expedição.
    whenAllowed(canFulfillmentRead, () => loadFulfillmentQueue(tenantId, "despachar").then(size)),
    whenAllowed(canFulfillmentRead, () => loadFulfillmentQueue(tenantId, "retirada").then(size)),
    whenAllowed(canProductsRead, () => countActiveWithoutStock(tenantId)),
  ]);

  const tasks: PanelTask[] = [];
  // Permissão que não deu para ler: a tarefa aparece como "não carregou" (nunca some nem vira zero).
  if (canOrders !== false) {
    const known = canOrders === true;
    tasks.push(
      { key: "paid_after_cancel", count: known ? paidAfterCancel : null },
      { key: "confirm_payment", count: known ? confirm : null },
      { key: "prepare", count: known ? prepare : null },
    );
  }
  if (canFulfillment !== false) {
    const known = canFulfillment === true;
    tasks.push({ key: "ship", count: known ? ship : null }, { key: "pickup", count: known ? pickup : null });
  }
  if (canProducts !== false) tasks.push({ key: "out_of_stock", count: canProducts === true ? outOfStock : null });

  return {
    hasOrders: canOrders === true && allOrders !== null ? allOrders > 0 : null,
    tasks,
    orderTotal: canOrders === true ? allOrders : null,
    activeWithoutStock: canProducts === true ? outOfStock : null,
  };
}

/** Uma leitura por pedido: o submenu com contadores (layout) e o início (página) dividem o mesmo resultado. */
export const getPanelTasks = cache(loadPanelTasks);
