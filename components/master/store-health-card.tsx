import { HEALTH_BAND_LABELS, HEALTH_SIGNAL_LABELS, type HealthBand } from "@/features/master/health";
import type { TenantHealthView } from "@/features/master/health-data";

const BAND_STYLES: Record<HealthBand, string> = {
  healthy: "bg-success-bg text-success",
  attention: "bg-warning-bg text-warning",
  risk: "bg-error/10 text-error",
};

/**
 * JON-266 K4 — card "Saúde da loja" no detalhe: a nota, a faixa e o porquê, sinal por sinal. Só números e frases
 * (nenhum valor em dinheiro), então aparece igual para MASTER e suporte.
 */
export function StoreHealthCard({ health }: { health: TenantHealthView | null }) {
  return (
    <section aria-labelledby="store-health-title" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="master-tenant-health">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-headline text-headline-sm text-on-surface" id="store-health-title">
          Saúde da loja
        </h2>
        {health ? (
          <span className={`rounded-full px-3 py-1 font-label text-label-md ${BAND_STYLES[health.band]}`} data-band={health.band} data-testid="master-tenant-health-band">
            {HEALTH_BAND_LABELS[health.band]} · {health.score}
          </span>
        ) : null}
      </div>
      {health ? (
        <>
          <p className="mt-1 font-body text-body-sm text-on-surface-variant">
            {health.mainReason ? `Principal motivo: ${health.mainReason}.` : "Nenhum sinal de alerta."} Nota de 0 a 100; cada sinal tira até o peso dele.
          </p>
          <ul className="mt-3 flex flex-col divide-y divide-line" data-testid="master-tenant-health-signals">
            {health.signals.map((signal) => (
              <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2" data-signal={signal.signal} key={signal.signal}>
                <span className="font-body text-body-md text-on-surface">{HEALTH_SIGNAL_LABELS[signal.signal]}</span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  {signal.penalty === null ? "Sem dado (fora da conta)" : signal.penalty === 0 ? `Sem desconto (peso ${signal.weight})` : `−${Math.round(signal.penalty)} de ${signal.weight}${signal.reason ? ` · ${signal.reason}` : ""}`}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 font-body text-body-sm text-on-surface-variant">Vendas do balcão e último acesso não entram na nota (precisam de RPC, janela).</p>
        </>
      ) : (
        <p className="mt-2 font-body text-body-sm text-on-surface-variant">Sem dado para calcular a nota agora.</p>
      )}
    </section>
  );
}
