import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { BrandMark } from "@/components/ui/brand-mark";
import { VerifyForm } from "@/components/mfa/verify-form";
import { resolvePostLoginDestination } from "@/features/auth/post-login-destination";
import { getMfaSession } from "@/features/mfa/state";

export const metadata: Metadata = { title: "Verificação em duas etapas — Only Seller" };

/** K2 — segundo passo do login. Só aparece para quem tem 2FA ativo e ainda não digitou o código nesta sessão. */
export default async function VerificarPage() {
  const session = await getMfaSession();
  if (!session) redirect("/login");
  if (!session.hasVerifiedFactor || session.currentLevel === "aal2") redirect(await resolvePostLoginDestination());

  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-hidden">
      <header className="z-50 flex w-full justify-center px-margin-mobile py-8 lg:absolute lg:left-0 lg:top-0 lg:justify-start lg:px-margin-desktop">
        <BrandMark />
      </header>
      <main className="relative z-10 mx-auto flex w-full max-w-container-max flex-grow items-center justify-center p-margin-mobile md:p-margin-desktop">
        <div className="relative z-10 w-full max-w-[420px]">
          <div className="mb-8 text-center lg:text-left">
            <h1 className="mb-2 font-headline text-headline-md text-on-surface">Verificação em duas etapas</h1>
            <p className="font-body text-body-md text-on-surface-variant">Digite o código de 6 números do seu aplicativo autenticador.</p>
          </div>
          <VerifyForm />
        </div>
      </main>
    </div>
  );
}
