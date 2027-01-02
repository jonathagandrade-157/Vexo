/**
 * F-1c — esqueleto da rota do dia enquanto o servidor responde: título, resumo e três cartões com as mesmas alturas
 * aproximadas dos reais (nome, endereço, telefone, ação), para a página não "pular" quando os dados chegam.
 * A pulsação respeita `prefers-reduced-motion` (`motion-safe`).
 */
const BLOCK = "rounded bg-surface-container-high motion-safe:animate-pulse";

export default function EntregasLoading() {
  return (
    <div aria-busy="true" aria-label="Carregando as entregas de hoje" className="space-y-6" data-testid="delivery-route-skeleton" role="status">
      <div className="space-y-3">
        <div className={`h-8 w-64 ${BLOCK}`} />
        <div className={`h-4 w-full max-w-xl ${BLOCK}`} />
      </div>
      <div className={`h-4 w-56 ${BLOCK}`} />
      {Array.from({ length: 3 }).map((_, index) => (
        <div className="flex flex-col gap-3 rounded-panel border border-line p-4" key={index}>
          <div className={`h-5 w-40 ${BLOCK}`} />
          <div className={`h-4 w-56 ${BLOCK}`} />
          <div className={`h-4 w-36 ${BLOCK}`} />
          <div className={`h-11 w-44 rounded-button ${BLOCK}`} />
        </div>
      ))}
    </div>
  );
}
