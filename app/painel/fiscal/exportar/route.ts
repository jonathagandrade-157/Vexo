import { fiscalExportResponse } from "@/features/fiscal/fiscal-export";
import { getCurrentMembership } from "@/features/painel/current-tenant";

/** CSV da competência da loja ativa (equipe com fiscal.view; o banco confere). */
export async function GET(request: Request) {
  const membership = await getCurrentMembership();
  const url = new URL(request.url);
  return fiscalExportResponse(membership?.tenant.id ?? null, url.searchParams.get("competencia"));
}
