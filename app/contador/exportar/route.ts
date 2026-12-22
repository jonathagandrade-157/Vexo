import { fiscalExportResponse } from "@/features/fiscal/fiscal-export";

/** CSV para o contador: só lojas com concessão ativa (o banco confere). */
export async function GET(request: Request) {
  const url = new URL(request.url);
  return fiscalExportResponse(url.searchParams.get("loja"), url.searchParams.get("competencia"));
}
