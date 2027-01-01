/**
 * F-marca — esqueleto da lista unificada de pedidos enquanto o servidor responde: título, ação, abas por canal, busca
 * e linhas da tabela com as mesmas colunas (Pedido, Canal, Cliente, Total, Sobrou, Situação, Atalhos), para a página
 * não "pular" quando os dados chegam (CLS). Só a lista; o detalhe `/painel/pedidos/[id]` tem a própria espera.
 * A pulsação respeita `prefers-reduced-motion` (`motion-safe`).
 */
const BLOCK = "rounded bg-surface-container-high motion-safe:animate-pulse";
const COLUMNS = ["w-20", "w-24", "w-32", "w-20", "w-16", "w-24", "w-28"];

export default function PedidosLoading() {
  return (
    <div aria-busy="true" aria-label="Carregando pedidos" className="space-y-6" data-testid="orders-skeleton" role="status">
      <div className="flex items-center justify-between gap-4">
        <div className={`h-8 w-40 ${BLOCK}`} />
        <div className={`h-10 w-32 rounded-button ${BLOCK}`} />
      </div>
      <div className="flex gap-2 overflow-hidden">
        {[28, 20, 24, 32].map((w, i) => (
          <div className={`h-9 rounded-full ${BLOCK}`} key={i} style={{ width: `${w * 4}px` }} />
        ))}
      </div>
      <div className={`h-10 w-full max-w-sm rounded-field ${BLOCK}`} />
      <div className="overflow-hidden rounded-panel border border-line">
        <div className="hidden gap-4 border-b border-line bg-raised px-4 py-3 md:flex">
          {COLUMNS.map((w, i) => (
            <div className={`h-3 ${w} rounded bg-surface-container-high`} key={i} />
          ))}
        </div>
        {Array.from({ length: 8 }).map((_, row) => (
          <div className="flex items-center gap-4 border-b border-line px-4 py-4 last:border-b-0" key={row}>
            {COLUMNS.map((w, i) => (
              <div className={`h-4 ${i > 1 ? "hidden md:block" : ""} ${w} ${BLOCK}`} key={i} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
