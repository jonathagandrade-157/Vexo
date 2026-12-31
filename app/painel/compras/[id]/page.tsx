import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ClosePurchaseOrder, ReceiveForm, ReturnForm } from "@/components/painel/purchases/purchase-forms";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getPurchaseOrder } from "@/features/purchases/purchase-data";
import { formatCents, PURCHASE_STATUS_LABELS } from "@/features/purchases/purchase-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Pedido de compra — Only Seller" };

interface PageProps {
  params: Promise<{ id: string }>;
}

function formatDate(value: string) {
  return formatBrasilia(value, "date");
}

export default async function PedidoCompraPage({ params }: PageProps) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const supabase = await createSupabaseServerClient();
  const [{ data: canManage }, { data: canEditProduct }, { data: canViewStock }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "purchases.manage" }),
    // JON-266 F: os atalhos do item só aparecem para quem pode abrir o destino.
    supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "products.update" }),
    supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "inventory.view" }),
  ]);
  const order = await getPurchaseOrder(membership.tenant.id, id);
  if (!order) notFound();
  const open = order.status === "ordered" || order.status === "partially_received";

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/compras">
          ← Compras
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">
          Pedido de compra #{order.number} · {order.supplierName}
        </h1>
        <p className="font-body text-body-sm text-on-surface-variant" data-testid="purchase-status">
          {PURCHASE_STATUS_LABELS[order.status]} · {order.ordered} peça(s) · faltam <strong data-testid="purchase-pending">{open ? order.pending : 0}</strong>
          {order.expectedAt ? ` · previsão ${formatDate(order.expectedAt)}` : ""} · pagamento {order.paymentTermsDays.join("/")} dias após receber
        </p>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Itens</h2>
        <div aria-label="Itens da compra" role="region" tabIndex={0} className="overflow-x-auto">
          <table className="w-full min-w-[640px] font-body text-body-sm" data-testid="purchase-items">
            <thead>
              <tr className="text-left text-on-surface-variant">
                <th className="p-2">Item</th>
                <th className="p-2">Pedido</th>
                <th className="p-2">Recebido</th>
                <th className="p-2">Recusado</th>
                <th className="p-2">Devolvido</th>
                <th className="p-2">Custo unit.</th>
                <th className="p-2">Frete rateado</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((i) => (
                <tr className="border-t border-surface-container-highest text-on-surface" data-testid="purchase-item" key={i.id}>
                  <td className="p-2">
                    {i.label}
                    {i.sku ? <span className="block text-on-surface-variant">{i.sku}</span> : null}
                    {/* JON-266 F: do item da compra para o produto e para o estoque (a entrada do que foi recebido aparece lá). */}
                    {canEditProduct || canViewStock ? (
                      <span className="mt-1 flex gap-3 font-label text-label-sm">
                        {canEditProduct ? (
                          <Link className="text-primary hover:underline" data-testid="purchase-item-product" href={`/painel/produtos/${i.productId}/editar`}>
                            Produto
                          </Link>
                        ) : null}
                        {canViewStock ? (
                          <Link className="text-primary hover:underline" data-testid="purchase-item-stock" href={`/painel/estoque/item?produto=${i.productId}${i.variantId ? `&variacao=${i.variantId}` : ""}`}>
                            Estoque
                          </Link>
                        ) : null}
                      </span>
                    ) : null}
                  </td>
                  <td className="p-2">{i.quantityOrdered}</td>
                  <td className="p-2">{i.quantityReceived}</td>
                  <td className="p-2">{i.quantityRejected}</td>
                  <td className="p-2">{i.quantityReturned}</td>
                  <td className="p-2">{formatCents(i.unitCostCents)}</td>
                  <td className="p-2">{formatCents(i.freightShareCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="font-body text-body-md text-on-surface">
          Total {formatCents(order.totalCents)} (frete {formatCents(order.freightCents)})
        </p>
      </section>

      {canManage && open ? (
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">Receber mercadoria</h2>
            <ClosePurchaseOrder orderId={order.id} pending={order.pending} />
          </div>
          <ReceiveForm items={order.items} orderId={order.id} />
        </section>
      ) : null}

      {canManage ? (
        <section className="flex flex-col gap-3">
          <h2 className="font-headline text-title-lg text-on-surface">Devolução ao fornecedor</h2>
          <ReturnForm items={order.items} orderId={order.id} />
        </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Recebimentos e devoluções</h2>
        {order.receipts.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nada recebido ainda.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="purchase-receipts">
            {order.receipts.map((r) => (
              <li className="flex flex-col gap-1 p-3 font-body text-body-sm" key={r.id}>
                <span className="font-label text-label-md text-on-surface">
                  {r.kind === "receipt" ? "Recebimento" : "Devolução"} em {formatBrasilia(r.createdAt, "dateTime")}
                  {r.kind === "receipt" ? ` · ${r.location}` : ""} · {formatCents(r.totalCents)}
                </span>
                <span className="text-on-surface-variant">
                  {r.lines
                    .map((l) =>
                      [
                        l.label,
                        l.received ? `${l.received} ok` : null,
                        l.rejected ? `${l.rejected} recusada(s)` : null,
                        l.returned ? `${l.returned} devolvida(s)` : null,
                        l.reason ? `(${l.reason})` : null,
                      ]
                        .filter(Boolean)
                        .join(" "),
                    )
                    .join(" · ")}
                  {r.createdByName ? ` — ${r.createdByName}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Contas a pagar geradas</h2>
        {order.payables.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">As parcelas são geradas a cada recebimento, conforme a condição negociada.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="purchase-payables">
            {order.payables.map((p, idx) => (
              <li className="flex justify-between p-2 font-body text-body-sm text-on-surface" key={idx}>
                <span>
                  {p.sourceType === "purchase_return" ? "Crédito" : "Parcela"} {p.installment}/{p.installments} · vence {formatDate(p.dueDate)}
                </span>
                <span className={p.amountCents < 0 ? "text-primary" : ""}>{formatCents(p.amountCents)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
