import { IMPORT_MAX_BYTES } from "./csv";

/** Folga do multipart (fronteiras e cabeçalhos dos campos) acima do arquivo. */
export const IMPORT_BODY_OVERHEAD = 64 * 1024;

/**
 * Decide, só pelos cabeçalhos, se o corpo pode ser lido. `request.formData()` carrega o corpo inteiro na memória antes
 * de qualquer checagem do arquivo; por isso a rota exige `Content-Length` válido e dentro do limite. Sem ele (ou com
 * `Transfer-Encoding`, o corpo em pedaços) a resposta é 411, nunca "zero bytes".
 * O teto de 4 MB é o que cabe no corpo padrão de 4,5 MB de uma Function da Vercel, que recusa acima disso antes do código rodar.
 */
export function checkImportBodyHeaders(headers: { get(name: string): string | null }): { status: 411 | 413; message: string } | null {
  const raw = headers.get("content-length");
  if (headers.get("transfer-encoding") || raw === null || !/^\d+$/.test(raw.trim())) {
    return { status: 411, message: "Não foi possível conferir o tamanho do envio. Tente de novo pelo navegador." };
  }
  if (Number(raw) > IMPORT_MAX_BYTES + IMPORT_BODY_OVERHEAD) {
    return { status: 413, message: `O arquivo passa de ${IMPORT_MAX_BYTES / 1024 / 1024} MB. Divida em partes menores.` };
  }
  return null;
}
