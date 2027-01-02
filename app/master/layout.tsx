import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { MasterHeader } from "@/components/master/header";
import { MasterSidebar } from "@/components/master/sidebar";
import { AccentSync } from "@/components/theme/accent-sync";
import Link from "next/link";

import { getCurrentPlatformAdminIdentity } from "@/features/master/current-admin";
import { getMfaGate, getMfaSession } from "@/features/mfa/state";
import { MASTER_DEGRADED_MESSAGE } from "@/features/mfa/gate";
import { getAccentChoice, getBgTint } from "@/features/theme/accent-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const ROLE_LABELS: Record<string, string> = { MASTER: "Administrador MASTER", SUPPORT_AGENT: "Suporte Only Seller" };

/**
 * Gate server-side único para TODAS as rotas `/master/*` (prompt §15) —
 * mesmo princípio do gate de `/painel` (Etapa 5), reaproveitando
 * `platform_admins`/`is_platform_admin()` (Etapa 2) via
 * `getCurrentPlatformAdmin()`. NUNCA confia em `role === "master"` vindo
 * do client (prompt §15) — a única fonte é a sessão + a tabela
 * `platform_admins`, a mesma que a RLS de escrita de
 * `plans`/`features`/`plan_features`/`subscriptions` usa.
 *
 * Sem sessão → /login (mesmo destino do painel do lojista). Com sessão
 * mas sem platform_admins → /painel (não é um erro, é só a pessoa errada
 * para esta área — devolve para onde ela de fato tem acesso).
 */
export default async function MasterLayout({ children }: { children: ReactNode }) {
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = await getCurrentPlatformAdminIdentity();
  if (!admin) redirect("/painel");

  // K2 — 2FA obrigatório para o administrador: com fator ativo, só entra em aal2; sem fator, vai ativar (quando o ambiente
  // exige). Enquanto a exigência não está ligada, entra com o aviso abaixo. Nenhuma página do master renderiza antes disto.
  const gate = await getMfaGate("master");
  if (gate === "verify") redirect("/2fa/verificar");
  if (gate === "enroll") redirect("/2fa/ativar");
  const mfa = gate === "degraded" ? await getMfaSession() : null;

  const { data: profile } = await supabase.from("profiles").select("full_name").eq("id", user.id).single();
  const userName = (profile?.full_name as string | undefined) ?? user.email ?? "Admin";
  const userInitial = userName.trim().charAt(0).toUpperCase() || "?";

  // JON-266 J — o master tem a PRÓPRIA paleta (cookie de outra área): a do lojista nunca o afeta.
  const accent = await getAccentChoice("master", user.id, null);
  const bgTint = await getBgTint("master", user.id, true);

  return (
    <div className="min-h-dvh bg-background" data-accent={accent} data-accent-root data-bg-tint={bgTint} data-master>
      <AccentSync area="master" current={accent} storeColor={null} tint={bgTint} tintAllowed userId={user.id} />
      <MasterSidebar adminRole={ROLE_LABELS[admin.role] ?? admin.role} isMaster={admin.role === "MASTER"} />
      <MasterHeader adminRole={ROLE_LABELS[admin.role] ?? admin.role} isMaster={admin.role === "MASTER"} userInitial={userInitial} userName={userName} />
      <main className="px-margin-mobile pb-24 pt-24 md:ml-[260px] md:px-margin-desktop md:pb-12">
        <div className="mx-auto max-w-[1440px]">
          {mfa && !mfa.hasVerifiedFactor ? (
            <p className="mb-6 rounded-lg border border-warning/30 bg-warning-bg px-4 py-3 font-body text-body-sm text-warning" data-testid="master-2fa-degraded" role="status">
              {MASTER_DEGRADED_MESSAGE}{" "}
              <Link className="font-label text-label-md underline" href="/master/seguranca">
                Ativar 2FA
              </Link>
            </p>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}
