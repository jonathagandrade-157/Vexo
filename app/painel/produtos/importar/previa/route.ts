import { NextResponse } from "next/server";

import { checkImportBodyHeaders } from "@/features/product-import/body-limit";
import { previewImport, resolveAccess } from "@/features/product-import/service";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const dynamic = "force-dynamic";

/**
 * K1 — o arquivo (até 4 MB) não cabe no limite de 1 MB das Server Actions, e subir esse limite valeria para TODAS as
 * ações do painel. Por isso a importação é uma rota própria: confere origem, tamanho e acesso (sessão, permissão,
 * plano) ANTES de ler o corpo, e o serviço valida tudo de novo no servidor.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request.headers)) return NextResponse.json({ status: "error", message: "Requisição não permitida." }, { status: 403 });
  const refused = checkImportBodyHeaders(request.headers);
  if (refused) return NextResponse.json({ status: "error", message: refused.message }, { status: refused.status });
  const early = await resolveAccess("stock");
  if ("error" in early) return NextResponse.json({ status: "error", message: early.error }, { status: 403 });
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ status: "error", message: "Não foi possível ler o envio. Tente de novo." }, { status: 400 });
  }
  return NextResponse.json(await previewImport(formData));
}
