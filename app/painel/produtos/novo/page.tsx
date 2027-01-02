import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ProductForm } from "@/components/painel/product-form";
import { canUsePriceCalculator } from "@/features/margin/calculator-data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Adicionar produto" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NovoProdutoPage({ searchParams }: { searchParams: Promise<{ salvo?: string; categoria?: string }> }) {
  const { salvo, categoria } = await searchParams;
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const { data: canCreate } = await supabase.rpc("has_permission", {
    p_tenant_id: tenant.id,
    p_permission_key: "products.create",
  });
  if (!canCreate) redirect("/painel/produtos");

  const { data: categories } = await supabase
    .from("categories")
    .select("id, name")
    .eq("tenant_id", tenant.id)
    .eq("status", "active")
    .order("name", { ascending: true });

  // JON-272 parte B — chegou de "Salvar e cadastrar outro": formulário vazio, categoria mantida e um link para o produto que acabou de ser salvo.
  // Os dois parâmetros só valem se existirem nesta loja (a RLS e o filtro de loja valem; um id de outra loja não mostra nada).
  const { data: saved } =
    salvo && UUID.test(salvo)
      ? await supabase.from("products").select("id, name").eq("id", salvo).eq("tenant_id", tenant.id).maybeSingle()
      : { data: null };
  const calculatorHref = (await canUsePriceCalculator(tenant.id)) ? "/painel/financeiro/calculadora" : undefined;
  const keptCategory = saved && categoria ? (categories ?? []).find((category) => category.id === categoria) : undefined;

  return (
    <>
      {saved ? (
        <p
          className="mb-4 rounded-lg border border-line bg-raised px-4 py-2 font-body text-body-sm text-on-surface"
          data-testid="product-saved-notice"
          role="status"
        >
          Produto salvo:{" "}
          <Link className="font-semibold underline" href={`/painel/produtos/${saved.id}/editar`}>
            {saved.name}
          </Link>
          .{keptCategory ? ` Categoria mantida: ${keptCategory.name}.` : ""}
        </p>
      ) : null}
      <ProductForm calculatorHref={calculatorHref} categories={categories ?? []} initialCategoryId={keptCategory?.id} key={saved?.id ?? "novo"} />
    </>
  );
}
