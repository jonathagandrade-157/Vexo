import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { EnrollGate } from "@/components/mfa/enroll-gate";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/ui/brand-mark";
import { getCurrentPlatformAdminIdentity } from "@/features/master/current-admin";
import { getMfaSession } from "@/features/mfa/state";

export const metadata: Metadata = { title: "Ativar verificação em duas etapas — Only Seller" };

/** K2 — ativação obrigatória do administrador (o lojista ativa em Segurança da conta, quando quiser). */
export default async function AtivarPage() {
  const session = await getMfaSession();
  if (!session) redirect("/login");
  if (session.hasVerifiedFactor && session.currentLevel !== "aal2") redirect("/2fa/verificar");
  const admin = await getCurrentPlatformAdminIdentity();
  if (!admin) redirect("/painel/configuracoes/seguranca");

  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-hidden">
      <header className="z-50 flex w-full justify-center px-margin-mobile py-8 lg:absolute lg:left-0 lg:top-0 lg:justify-start lg:px-margin-desktop">
        <BrandMark />
      </header>
      <main className="relative z-10 mx-auto flex w-full max-w-container-max flex-grow items-center justify-center p-margin-mobile md:p-margin-desktop">
        <div className="relative z-10 w-full max-w-[520px]">
          <div className="mb-8 text-center lg:text-left">
            <h1 className="mb-2 font-headline text-headline-md text-on-surface">Ative a verificação em duas etapas</h1>
            <p className="font-body text-body-md text-on-surface-variant">Contas de administrador exigem um código do aplicativo autenticador a cada entrada.</p>
          </div>
          <EnrollGate
            continueHref="/master"
            continueLabel="Ir para o painel master"
            enrolled={session.hasVerifiedFactor}
            enrolledView={
              <div className="space-y-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6">
                <p className="font-body text-body-md text-on-surface">A verificação em duas etapas já está ativa nesta conta.</p>
                <Button href="/master">Ir para o painel master</Button>
              </div>
            }
          />
        </div>
      </main>
    </div>
  );
}
