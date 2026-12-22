import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Área do contador — VEXO", robots: { index: false } };

/**
 * Área do contador (JON-190): só as lojas que concederam acesso, só a
 * exportação por competência. O banco confere a concessão em cada download.
 */
export default async function ContadorPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data } = await supabase.rpc("fiscal_accountant_stores");
  const stores = (data ?? []) as Array<{ tenant_id: string; store_name: string; expires_at: string }>;
  const month = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 7);

  return (
    <main className="mx-auto flex min-h-screen max-w-[760px] flex-col gap-6 bg-background px-4 py-10">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Área do contador</h1>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">Exporte os documentos fiscais por competência das lojas que liberaram acesso para você.</p>
      </div>
      {stores.length === 0 ? (
        <p className="font-body text-body-md text-on-surface-variant" data-testid="accountant-empty">
          Nenhuma loja liberou acesso para esta conta.
        </p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="accountant-stores">
          {stores.map((s) => (
            <li className="flex flex-col gap-3 rounded-lg border border-surface-container-highest p-4" key={s.tenant_id}>
              <div>
                <p className="font-label text-label-md text-on-surface">{s.store_name}</p>
                <p className="font-body text-body-sm text-on-surface-variant">Acesso até {new Date(s.expires_at).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}</p>
              </div>
              <form action="/contador/exportar" className="flex flex-wrap items-end gap-2" method="get">
                <input name="loja" type="hidden" value={s.tenant_id} />
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-md text-on-surface">Competência</span>
                  <input className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md" defaultValue={month} name="competencia" type="month" />
                </label>
                <button className="rounded-lg bg-primary px-4 py-2.5 font-label text-label-md text-on-primary" type="submit">
                  Exportar CSV
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
