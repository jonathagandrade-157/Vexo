import { NextResponse } from "next/server";

import { IMPORT_MAX_BYTES } from "@/features/product-import/csv";
import { previewImport, resolveAccess } from "@/features/product-import/service";
import { isSameOriginRequest } from "@/lib/security/same-origin";

export const dynamic = "force-dynamic";

/**
 * K1 — o arquivo (até 5 MB) não cabe no limite de 1 MB das Server Actions, e subir esse limite valeria para TODAS as
 * ações do painel. Por isso a importação é uma rota própria: confere origem, tamanho e acesso (sessão, permissão,
 * plano) ANTES de ler o corpo, e o serviço valida tudo de novo no servidor.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request.headers)) return NextResponse.json({ status: "error", message: "Requisição não permitida." }, { status: 403 });
  const length = Number(request.headers.get("content-length") ?? "0");
  if (!Number.isFinite(length) || length > IMPORT_MAX_BYTES + 64 * 1024) {
    return NextResponse.json({ status: "error", message: `O arquivo passa de ${IMPORT_MAX_BYTES / 1024 / 1024} MB. Divida em partes menores.` }, { status: 413 });
  }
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
