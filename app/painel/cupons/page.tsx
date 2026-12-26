import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { CouponCardActions } from "@/components/painel/coupons/coupon-card-actions";
import { CouponCreateForm } from "@/components/painel/coupons/coupon-create-form";
import { CouponLinkCopy, type CouponLinkOption } from "@/components/painel/coupons/coupon-link-copy";
import { isStorefrontShippingEnabled } from "@/features/storefront/purchase-info";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { UpgradeCta } from "@/components/painel/upgrade-cta";
import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";
import { COUPON_STATE_LABEL, couponDisplayState, couponValueLabel, toBrasiliaLocalInput, type CouponDisplayState } from "@/features/coupons/coupon-display";
import { listCoupons } from "@/features/coupons/panel-data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { formatPrice } from "@/features/products/format-price";
import { formatBrasilia } from "@/lib/date/brasilia";
import { getPublicEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Cupons — VEXO" };

const STATE_STYLE: Record<CouponDisplayState, string> = {
  active: "bg-primary/10 text-primary",
  scheduled: "bg-surface-container-high text-on-surface",
  paused: "bg-surface-container-high text-on-surface-variant",
  expired: "bg-surface-container-high text-on-surface-variant",
  sold_out: "bg-error-container/20 text-error",
};

/**
 * Cupons de desconto da loja (JON-222 Vendas 1). O plano decide se a loja
 * tem o recurso; ver exige `coupons.view`; criar, alterar limites e pausar,
 * `coupons.manage`. Vendas pagas e aguardando pagamento ficam separadas:
 * um pedido pendente segura o uso até ser pago ou cancelado.
 */
export default async function CuponsPage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const context = await getTenantCommercialContext(tenant.id);
  if (!hasFeature(context, "coupons")) return <UpgradeCta featureName="Cupons de desconto" />;

  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "coupons.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "coupons.manage" }),
  ]);
  if (!canView) return <PanelEmptyState description="Sua função não tem acesso aos cupons da loja." icon="lock" title="Sem permissão" />;

  const [coupons, shippingEnabled, productRows, categoryRows] = await Promise.all([
    listCoupons(supabase, tenant.id),
    isStorefrontShippingEnabled(tenant.id),
    // Destinos do "Link do cupom": produtos ativos e categorias, por nome.
    supabase.from("products").select("name, slug").eq("tenant_id", tenant.id).eq("status", "active").order("name").limit(500),
    supabase.from("categories").select("name, slug").eq("tenant_id", tenant.id).order("name").limit(200),
  ]);
  const linkProducts: CouponLinkOption[] = (productRows.data ?? []).filter((row) => row.slug);
  const linkCategories: CouponLinkOption[] = (categoryRows.data ?? []).filter((row) => row.slug);
  const siteOrigin = getPublicEnv().NEXT_PUBLIC_SITE_URL;
  const now = new Date();

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div className="flex flex-col gap-1">
        <h1 className="font-headline text-headline-md text-on-surface">Cupons</h1>
        <p className="font-body text-body-md text-on-surface-variant">Códigos de desconto para divulgar. O comprador digita o código no carrinho ou no checkout.</p>
      </div>

      {canManage ? (
        <details className="group rounded-xl border border-surface-container-highest bg-surface-container-low" open={coupons.length === 0 || undefined}>
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 font-label text-label-lg text-on-surface [&::-webkit-details-marker]:hidden" data-testid="coupon-new-toggle">
            Novo cupom
            <span aria-hidden className="material-symbols-outlined text-xl text-on-surface-variant transition-transform group-open:rotate-180">
              expand_more
            </span>
          </summary>
          <div className="border-t border-surface-container-highest p-4">
            <CouponCreateForm shippingEnabled={shippingEnabled} />
          </div>
        </details>
      ) : null}

      {coupons.length === 0 ? (
        <PanelEmptyState
          description={canManage ? "Crie o primeiro cupom acima. Ele aparece aqui com os usos e as vendas." : "Os cupons criados pela loja aparecem aqui com os usos e as vendas."}
          icon="sell"
          title="Nenhum cupom ainda"
        />
      ) : (
        <ul className="grid gap-4 md:grid-cols-2" data-testid="coupon-list">
          {coupons.map((coupon) => {
            const state = couponDisplayState(coupon, now);
            return (
              <li className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface p-4" data-testid="coupon-card" key={coupon.id}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-col">
                    <p className="break-all font-headline text-headline-sm text-on-surface" data-testid="coupon-card-code">
                      {coupon.code}
                    </p>
                    <p className="font-body text-body-md text-on-surface-variant">
                      {couponValueLabel(coupon.kind, coupon.percentOff, coupon.amountOff)}
                      {coupon.minSubtotal > 0 ? ` · a partir de ${formatPrice(coupon.minSubtotal)}` : ""}
                    </p>
                  </div>
                  <span className={`flex-shrink-0 rounded-full px-3 py-1 font-label text-label-sm ${STATE_STYLE[state]}`} data-testid="coupon-card-state">
                    {COUPON_STATE_LABEL[state]}
                  </span>
                </div>

                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 font-body text-body-sm">
                  <div className="flex flex-col">
                    <dt className="text-on-surface-variant">Usos</dt>
                    <dd className="text-on-surface" data-testid="coupon-card-uses">
                      {coupon.usesCount}
                      {coupon.usageLimit !== null ? ` de ${coupon.usageLimit}` : ""}
                      {coupon.perCustomerLimit !== null ? ` · ${coupon.perCustomerLimit} por cliente` : ""}
                    </dd>
                  </div>
                  <div className="flex flex-col">
                    <dt className="text-on-surface-variant">Validade</dt>
                    <dd className="text-on-surface">
                      {coupon.startsAt ? `De ${formatBrasilia(coupon.startsAt)} ` : ""}
                      {coupon.endsAt ? `até ${formatBrasilia(coupon.endsAt)}` : coupon.startsAt ? "sem fim" : "Sem data de fim"}
                    </dd>
                  </div>
                  <div className="flex flex-col">
                    <dt className="text-on-surface-variant">Pagos</dt>
                    <dd className="text-on-surface" data-testid="coupon-card-paid">
                      {coupon.paidOrders} {coupon.paidOrders === 1 ? "pedido" : "pedidos"} · {formatPrice(coupon.paidTotal)}
                      {coupon.paidDiscount > 0 ? <span className="block text-on-surface-variant">desconto dado: {formatPrice(coupon.paidDiscount)}</span> : null}
                    </dd>
                  </div>
                  <div className="flex flex-col">
                    <dt className="text-on-surface-variant">Aguardando pagamento</dt>
                    <dd className="text-on-surface" data-testid="coupon-card-awaiting">
                      {coupon.awaitingOrders} {coupon.awaitingOrders === 1 ? "pedido" : "pedidos"} · {formatPrice(coupon.awaitingTotal)}
                    </dd>
                  </div>
                </dl>

                <CouponLinkCopy categories={linkCategories} code={coupon.code} origin={siteOrigin} products={linkProducts} storeSlug={tenant.slug} />

                {canManage ? (
                  <CouponCardActions
                    code={coupon.code}
                    couponId={coupon.id}
                    initial={{
                      usageLimit: coupon.usageLimit === null ? "" : String(coupon.usageLimit),
                      perCustomerLimit: coupon.perCustomerLimit === null ? "" : String(coupon.perCustomerLimit),
                      endsLocal: toBrasiliaLocalInput(coupon.endsAt),
                    }}
                    status={coupon.status}
                    usesCount={coupon.usesCount}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
