import type { Metadata } from "next";

import { AccentSelector } from "@/components/theme/accent-selector";
import { lockoutPolicyRows } from "@/features/auth/lockout/policy";
import { recoveryPolicyRows } from "@/features/auth/recovery/policy";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { ACCENT_PRESET_COPY, DEFAULT_ACCENT } from "@/features/theme/accent";
import { getAccentChoice } from "@/features/theme/accent-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Configurações — Only Seller Master" };

/**
 * Configurações da plataforma. Por enquanto só leitura: os números abaixo
 * moram no código e só passam a ser ajustáveis por aqui quando a tabela
 * `platform_settings` existir (SQL em docs/drafts/k0-auth-lockout.sql, para a
 * janela de migration). Só o MASTER vai poder alterar; o suporte lê.
 */
export default async function MasterConfiguracoesPage() {
  const admin = await getCurrentPlatformAdmin();
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const accent = user ? await getAccentChoice("master", user.id, null) : DEFAULT_ACCENT;
  const defaultAccentName = ACCENT_PRESET_COPY[DEFAULT_ACCENT].name;
  const sections = [
    { title: "Segurança de acesso", description: "Bloqueio por senhas erradas no login (lojista e master).", rows: lockoutPolicyRows() },
    { title: "Recuperação de senha", description: "Código de 6 dígitos enviado por e-mail (esqueci a senha e troca de senha).", rows: recoveryPolicyRows() },
    {
      title: "Aparência da plataforma",
      description: "Cor de destaque que cada painel usa quando a pessoa ainda não escolheu a própria.",
      rows: [
        { label: "Paleta padrão do painel do lojista", value: defaultAccentName },
        { label: "Paleta padrão do master", value: defaultAccentName },
      ],
    },
  ];

  return (
    <div className="master-page-in mx-auto flex max-w-[900px] flex-col gap-8">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Configurações</h1>
        <p className="mt-1 font-body text-body-md text-on-surface-variant">
          Valores em vigor na plataforma. Ajustáveis após a janela de migration
          {admin?.role === "MASTER" ? "; só o MASTER poderá alterar." : "; você tem acesso de leitura."}
        </p>
      </div>

      {user ? (
        <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="master-accent">
          <AccentSelector area="master" current={accent} storeColor={null} userId={user.id} />
        </div>
      ) : null}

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
