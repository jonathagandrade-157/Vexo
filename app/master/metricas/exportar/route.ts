import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { loadMetricsReport } from "@/features/master/metrics/data";
import { parseMetricsFilters } from "@/features/master/metrics/filters";
import { chartCsv, chartTable, isChartKey } from "@/features/master/metrics/tables";
import { brasiliaDateISO } from "@/lib/date/brasilia";

/**
 * JON-266 G — exportação CSV de um gráfico do painel de métricas, com o recorte da URL.
 * Só MASTER. Quem não é (lojista, suporte, visitante) recebe 404, igual a uma rota que não existe: nada confirma que o
 * painel existe nem devolve número algum.
 */
export async function GET(request: Request) {
  const admin = await getCurrentPlatformAdmin();
  if (!admin || admin.role !== "MASTER") return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

  const params = new URL(request.url).searchParams;
  const chart = params.get("grafico");
  if (!isChartKey(chart)) return new Response("Gráfico desconhecido", { status: 400, headers: { "Cache-Control": "no-store" } });

  const { filters } = parseMetricsFilters(Object.fromEntries(params));
  const report = await loadMetricsReport(filters);
  const csv = chartCsv(chartTable(chart, report));
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="metricas-${chart}-${brasiliaDateISO()}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
