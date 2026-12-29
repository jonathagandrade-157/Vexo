import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { RegisterSerialsForm, SerialProductForm } from "@/components/painel/serials/serial-forms";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { listSerialProducts } from "@/features/serials/serials-data";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Configurar números de série — Only Seller" };

/**
 * JON-196: marcar quais produtos têm unidade rastreada, o prazo de
 * garantia e registrar as séries das unidades que já estão no estoque.
 */
export default async function ConfigurarSeriesPage({ searchParams }: { searchParams: Promise<{ produto?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const { data: canManage } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "serials.manage" });
  if (!canManage) return <PanelEmptyState description="Só dono, administrador e gerente configuram números de série." icon="lock" title="Sem permissão" />;
  const params = await searchParams;
  const search = (params.produto ?? "").slice(0, 100);
  const products = await listSerialProducts(supabase, tenant.id, search);

  return (
    <div className="mx-auto flex max-w-[1000px] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/estoque/series">
          ← Números de série e garantia
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Configurar números de série</h1>
        <p className="max-w-2xl font-body text-body-md text-on-surface-variant">
          Marque só os produtos em que cada unidade precisa ser identificada (eletrônicos, ferramentas). Registre as séries depois de dar entrada na compra: a Only Seller não aceita mais séries do que
          unidades físicas no estoque.
        </p>
      </div>
      <form className="flex gap-2" role="search">
        <input
          aria-label="Buscar produto"
          className="w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md"
          data-testid="serial-product-search"
          defaultValue={search}
          name="produto"
          placeholder="Buscar produto pelo nome"
        />
        <button className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md" type="submit">
          Buscar
        </button>
      </form>
      {products.length === 0 ? (
        <p className="font-body text-body-sm text-on-surface-variant">Nenhum produto encontrado.</p>
      ) : (
        <ul className="flex flex-col gap-4" data-testid="serial-products">
          {products.map((p) => (
            <li className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4" data-testid="serial-product" key={p.productId}>
              <SerialProductForm name={p.name} productId={p.productId} track={p.trackSerial} warrantyMonths={p.warrantyMonths} />
              {p.trackSerial ? (
                <div className="grid gap-4 md:grid-cols-2">
                  {p.variants.map((v) => (
                    <div className="flex flex-col gap-2 rounded-lg border border-outline-variant/30 p-3" key={v.id ?? "produto"}>
                      <p className="font-body text-body-sm text-on-surface" data-testid="serial-variant-count">
                        {v.label}: {v.inStock} série(s) para {v.physical} unidade(s) no estoque
                      </p>
                      <RegisterSerialsForm label={v.id ? `${p.name} · ${v.label}` : p.name} productId={p.productId} variantId={v.id} />
                    </div>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
