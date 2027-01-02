import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { RouteOrderCard } from "@/components/painel/delivery-route/route-order-card";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { buttonClassName } from "@/components/ui/button";
import { buildDeliveryRoute } from "@/features/shipping/delivery-route";
import { isDeliveryRouteEnabled, loadDeliveryRoute } from "@/features/shipping/delivery-route-data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { brasiliaDateISO } from "@/lib/date/brasilia";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Entregas do dia" };
export const dynamic = "force-dynamic";

/**
 * Pedidos → Entrega própria de hoje (F-1c). Ver exige `orders.view` e a chave `own_delivery_route` no plano (o MASTER liga e
 * desliga na matriz); marcar "saiu" e "entregue" exige `orders.update`, e confirmar o recebimento na porta também `payments.view`.
 * "Hoje" é o dia de Brasília. Nada é enviado: o aviso ao cliente é um link wa.me.
 */
export default async function DeliveryRoutePage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canAct }, { data: canPayments }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "orders.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "orders.update" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "payments.view" }),
  ]);

  const header = (
    <div className="flex flex-col gap-2">
      <h1 className="font-headline text-headline-md text-fg">Entrega própria de hoje</h1>
      <p className="max-w-3xl font-body text-body-sm text-fg-muted">
        A rota do dia: endereço, telefone e o que cobrar na porta. Marque quando o pedido sair e quando for entregue; o aviso ao cliente abre o seu WhatsApp, nada é enviado
        sozinho.
      </p>
    </div>
  );

  if (!canView) {
    return (
      <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
        {header}
        <PanelEmptyState description="Sua função não tem acesso aos pedidos desta loja." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  if (!(await isDeliveryRouteEnabled(tenant.id))) {
    return (
      <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
        {header}
        <div className="flex flex-col items-start gap-3 rounded-panel border border-line bg-panel p-6" data-testid="delivery-route-not-in-plan">
          <h2 className="font-headline text-headline-sm text-fg">As entregas do dia não estão no seu plano</h2>
          <p className="font-body text-body-md text-fg-muted">Para liberar, escolha um plano que inclua esse recurso em Assinatura.</p>
          <Link className={buttonClassName({ variant: "secondary" })} href="/painel/assinatura">
            Ver planos
          </Link>
        </div>
      </div>
    );
  }

  const loaded = await loadDeliveryRoute(tenant.id);
  if (loaded.status === "error") {
    return (
      <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
        {header}
        <p className="rounded-panel border border-critical/30 bg-critical-bg p-6 font-body text-body-md text-critical" data-testid="delivery-route-error" role="alert">
          Não deu para carregar as entregas agora. Atualize a página em alguns instantes.
        </p>
      </div>
    );
  }

  const today = brasiliaDateISO();
  const route = buildDeliveryRoute(loaded.orders, today, (iso) => brasiliaDateISO(new Date(iso)));
  const open = route.late.length + route.today.length;
  const card = (order: (typeof loaded.orders)[number]) => <RouteOrderCard canAct={canAct === true} canConfirmPayment={canPayments === true} key={order.id} order={order} />;

  return (
    <div className="mx-auto flex max-w-[1180px] flex-col gap-8">
      {header}

      <p className="font-body text-body-md text-fg" data-testid="delivery-route-summary" data-late={route.late.length} data-today={route.today.length} data-done={route.doneToday.length}>
        {open === 0 ? "Nenhuma entrega na rota agora." : `${open} ${open === 1 ? "entrega" : "entregas"} na rota`}
        {route.doneToday.length > 0 ? ` · ${route.doneToday.length} já ${route.doneToday.length === 1 ? "entregue" : "entregues"} hoje` : ""}
      </p>

      {route.late.length > 0 ? (
        <section aria-labelledby="route-late" className="flex flex-col gap-3" data-testid="route-late">
          <h2 className="font-headline text-headline-sm text-fg" id="route-late">
            Atrasadas ({route.late.length})
          </h2>
          <ul className="flex flex-col gap-3">{route.late.map(card)}</ul>
        </section>
      ) : null}

      <section aria-labelledby="route-today" className="flex flex-col gap-3" data-testid="route-today">
        <h2 className="font-headline text-headline-sm text-fg" id="route-today">
          Hoje ({route.today.length})
        </h2>
        {route.today.length === 0 ? (
          <p className="rounded-panel border border-line bg-panel p-6 font-body text-body-md text-fg-muted" data-testid="route-empty">
            Nenhum pedido de entrega própria para hoje.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">{route.today.map(card)}</ul>
        )}
      </section>

      {route.doneToday.length > 0 ? (
        <section aria-labelledby="route-done" className="flex flex-col gap-3" data-testid="route-done">
          <h2 className="font-headline text-headline-sm text-fg" id="route-done">
            Entregues hoje ({route.doneToday.length})
          </h2>
          <ul className="flex flex-col gap-3">{route.doneToday.map(card)}</ul>
        </section>
      ) : null}

      {route.upcoming > 0 || route.unpaid > 0 ? (
        <div className="flex flex-col gap-1 font-body text-body-sm text-fg-muted" data-testid="route-notes">
          {route.upcoming > 0 ? <p>{route.upcoming === 1 ? "1 entrega agendada" : `${route.upcoming} entregas agendadas`} para os próximos dias.</p> : null}
          {route.unpaid > 0 ? (
            <p>
              {route.unpaid === 1 ? "1 pedido aguarda" : `${route.unpaid} pedidos aguardam`} pagamento e {route.unpaid === 1 ? "não entra" : "não entram"} na rota.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
