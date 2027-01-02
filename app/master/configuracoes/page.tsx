import type { Metadata } from "next";

import { OwnDeliveryPlatformLimitsForm } from "@/components/master/own-delivery-platform-limits-form";
import { OwnDeliveryDistanceLimitsForm } from "@/components/master/own-delivery-distance-limits-form";
import { saveOwnDeliveryDistanceLimitsAction, saveOwnDeliveryPlatformLimitsAction } from "@/features/master/delivery-actions";
import { readDistanceLimits } from "@/features/shipping/distance-save";
import { readPlatformLimits } from "@/features/shipping/schedule-save";
import { AccentSelector } from "@/components/theme/accent-selector";
import { PlatformAccentForm } from "@/components/theme/platform-accent-form";
import { lockoutPolicyRows } from "@/features/auth/lockout/policy";
import { recoveryPolicyRows } from "@/features/auth/recovery/policy";
import { StatusBadge } from "@/components/ui/status-badge";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { getPlatformIntegrations } from "@/features/master/integrations-data";
import { ACCENT_PRESET_COPY, DEFAULT_ACCENT } from "@/features/theme/accent";
import { getAccentChoice, getBgTint } from "@/features/theme/accent-server";
import { getPlatformDefaultAccent } from "@/features/theme/platform-accent";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Configurações — Only Seller Master" };

/**
 * Configurações da plataforma. Os números de segurança abaixo moram no código
 * e só passam a ser ajustáveis por aqui depois da janela de migration (SQL em
 * supabase/migrations/20270102120000_k0_auth_lockout.sql). A paleta padrão de cada painel já é editável
 * pelo MASTER (tabela `platform_settings`, rascunho em
 * supabase/migrations/20270102121000_platform_settings.sql; antes da janela o botão avisa que ainda não
 * existe). O suporte só lê.
 */
export default async function MasterConfiguracoesPage() {
  const admin = await getCurrentPlatformAdmin();
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const accent = user ? await getAccentChoice("master", user.id, null) : DEFAULT_ACCENT;
  const bgTint = user ? await getBgTint("master", user.id, true) : "neutral";
  const [painelDefault, masterDefault] = await Promise.all([getPlatformDefaultAccent("painel"), getPlatformDefaultAccent("master")]);
  const isMaster = admin?.role === "MASTER";
  const integrations = getPlatformIntegrations();
  const deliveryLimits = await readPlatformLimits(supabase);
  const distanceLimits = await readDistanceLimits(supabase);
  const sections = [
    { title: "Segurança de acesso", description: "Bloqueio por senhas erradas no login (lojista e master).", rows: lockoutPolicyRows() },
    { title: "Recuperação de senha", description: "Código de 6 dígitos enviado por e-mail (esqueci a senha e troca de senha).", rows: recoveryPolicyRows() },
  ];

  return (
    <div className="master-page-in mx-auto flex max-w-[900px] flex-col gap-8">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Configurações</h1>
        <p className="mt-1 font-body text-body-md text-on-surface-variant">
          Valores em vigor na plataforma. Os de segurança são ajustáveis após a janela de migration
          {isMaster ? "; só o MASTER poderá alterar." : "; você tem acesso de leitura."}
        </p>
      </div>

      {user ? (
        <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="master-accent">
          <AccentSelector area="master" current={accent} currentTint={bgTint} platformDefault={masterDefault} storeColor={null} tintAllowed userId={user.id} />
        </div>
      ) : null}

      <section aria-labelledby="cfg-aparencia" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="platform-accent">
        <h2 className="font-headline text-body-lg font-semibold text-on-surface" id="cfg-aparencia">
          Aparência da plataforma
        </h2>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">Cor de destaque que cada painel usa quando a pessoa ainda não escolheu a própria.</p>
        {isMaster ? (
          <div className="mt-2 divide-y divide-surface-container-highest/60">
            <PlatformAccentForm area="painel" current={painelDefault} label="Paleta padrão do painel do lojista" />
            <PlatformAccentForm area="master" current={masterDefault} label="Paleta padrão do master" />
          </div>
        ) : (
          <dl className="mt-4 divide-y divide-surface-container-highest/60" data-testid="platform-accent-readonly">
            {[
              { label: "Paleta padrão do painel do lojista", value: ACCENT_PRESET_COPY[painelDefault].name },
              { label: "Paleta padrão do master", value: ACCENT_PRESET_COPY[masterDefault].name },
            ].map((row) => (
              <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:justify-between" key={row.label}>
                <dt className="font-body text-body-md text-on-surface">{row.label}</dt>
                <dd className="font-body text-body-md text-on-surface-variant">{row.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section aria-labelledby="cfg-entrega" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="platform-delivery-limits-section">
        <h2 className="font-headline text-body-lg font-semibold text-on-surface" id="cfg-entrega">
          Agendamento da entrega própria
        </h2>
        <p className="mb-4 mt-1 font-body text-body-sm text-on-surface-variant">
          Tetos que nenhuma loja pode passar e padrões de uma loja nova. Baixar um teto não altera as lojas já configuradas: vale na próxima gravação de cada uma.
        </p>
        {deliveryLimits ? (
          <OwnDeliveryPlatformLimitsForm action={saveOwnDeliveryPlatformLimitsAction} canManage={isMaster} initial={deliveryLimits} />
        ) : (
          <p className="font-body text-body-sm text-on-surface-variant">Ainda não disponível neste ambiente.</p>
        )}
      </section>

      <section aria-labelledby="cfg-distancia" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="platform-distance-limits-section">
        <h2 className="font-headline text-body-lg font-semibold text-on-surface" id="cfg-distancia">
          Preço por distância da entrega própria
        </h2>
        <p className="mb-4 mt-1 font-body text-body-sm text-on-surface-variant">
          Raio máximo e faixa do fator de rota que nenhuma loja pode passar. Baixar um teto não altera as lojas já configuradas: vale na próxima gravação de cada uma.
        </p>
        {distanceLimits ? (
          <OwnDeliveryDistanceLimitsForm action={saveOwnDeliveryDistanceLimitsAction} canManage={isMaster} initial={distanceLimits} />
        ) : (
          <p className="font-body text-body-sm text-on-surface-variant">Ainda não disponível neste ambiente.</p>
        )}
      </section>

      <section aria-labelledby="cfg-integracoes" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="platform-integrations">
        <h2 className="font-headline text-body-lg font-semibold text-on-surface" id="cfg-integracoes">
          Integrações da plataforma
        </h2>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">
          Mostra só se a chave está configurada neste ambiente. O valor nunca aparece aqui e não há campo para digitar segredo: as chaves ficam no ambiente de produção.
        </p>
        <ul className="mt-2 divide-y divide-surface-container-highest/60">
          {integrations.map((item) => (
            <li className="flex flex-col gap-2 py-4" data-integration={item.id} data-state={item.state} data-testid="integration-row" key={item.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-label text-label-md text-on-surface">{item.name}</p>
                <StatusBadge badge={item.state} tone={item.state === "configured" ? "success" : item.state === "missing" ? "warning" : "neutral"}>
                  {item.state === "configured" ? "Configurada" : item.state === "missing" ? "Falta configurar" : item.state === "no_credential" ? "Sem chave necessária" : "Ainda não existe"}
                </StatusBadge>
              </div>
              <p className="font-body text-body-sm text-on-surface-variant">
                <span className="text-on-surface">O que libera: </span>
                {item.unlocks}
              </p>
              {item.state === "missing" || item.state === "no_credential" ? (
                <>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    <span className="text-on-surface">Como configurar: </span>
                    {item.howTo}
                  </p>
                  {item.state === "missing" ? (
                    <p className="font-body text-body-sm text-on-surface-variant" data-testid="integration-missing">
                      <span className="text-on-surface">Variáveis que faltam: </span>
                      {item.missing.join(", ")}
                    </p>
                  ) : null}
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      {sections.map((section) => (
        <section aria-labelledby={`cfg-${section.title}`} className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" key={section.title}>
          <h2 className="font-headline text-body-lg font-semibold text-on-surface" id={`cfg-${section.title}`}>
            {section.title}
          </h2>
          <p className="mt-1 font-body text-body-sm text-on-surface-variant">{section.description}</p>
          <dl className="mt-4 divide-y divide-surface-container-highest/60" data-testid="master-config-rows">
            {section.rows.map((row) => (
              <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:justify-between" key={row.label}>
                <dt className="font-body text-body-md text-on-surface">{row.label}</dt>
                <dd className="font-body text-body-md tabular-nums text-on-surface-variant">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 font-label text-label-sm text-on-surface-variant">Ajustável após a janela</p>
        </section>
      ))}
    </div>
  );
}
