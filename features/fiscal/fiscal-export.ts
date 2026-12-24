import "server-only";

import { NextResponse } from "next/server";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { exportCsv, parseCompetence, type ExportRow } from "./fiscal-schema";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * CSV por competência. A autorização é do banco (`fiscal_export`): equipe
 * com fiscal.view ou contador com concessão ativa daquela loja.
 */
export async function fiscalExportResponse(tenantId: string | null, competenceRaw: string | null): Promise<Response> {
  const competence = parseCompetence(competenceRaw);
  if (!tenantId || !UUID.test(tenantId) || !competence) return NextResponse.json({ error: "Competência inválida." }, { status: 400 });
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Entre na sua conta." }, { status: 401 });
  const { data, error } = await supabase.rpc("fiscal_export", { p_tenant_id: tenantId, p_competence: competence });
  if (error) return NextResponse.json({ error: "Sem acesso a esta loja." }, { status: 403 });
  return new Response(exportCsv((data ?? []) as ExportRow[]), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="fiscal-${competence.slice(0, 7)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
