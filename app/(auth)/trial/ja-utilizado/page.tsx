import type { Metadata } from "next";
import Link from "next/link";

import { Logo } from "@/components/brand/logo";
import { Icon } from "@/components/ui/icon";

export const metadata: Metadata = {
  title: "Acesso indisponível — Only Seller",
};

/**
 * Recreates `vexo_erro_trial_j_utilizado` (Stitch). Reached only after
 * public.start_trial_for_tenant() rejects with TRIAL_ALREADY_USED, or a
 * profiles.cpf_hash unique-violation during signup (features/auth/
 * actions.ts) — never guessed or set by the client.
 */
export default function TrialJaUtilizadoPage() {
  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden">

      <main className="relative z-10 flex w-full max-w-md flex-col items-center px-margin-mobile md:px-0">
        <div className="mb-10 text-center">
          <Logo className="mx-auto" height={40} />
        </div>

        <div className="group relative flex w-full flex-col items-center overflow-hidden rounded-xl border border-outline-variant bg-surface-container-low p-8 text-center">
          <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-full border border-outline-variant bg-surface-container-high">
            <Icon name="info" size={32} className="text-outline" />
          </div>

          <h1 className="mb-3 font-headline text-headline-sm text-on-surface">
            Acesso indisponível
          </h1>
          <p className="mb-10 max-w-[280px] font-body text-body-md leading-relaxed text-on-surface-variant">
            Este CPF/CNPJ já utilizou o período de teste gratuito da Only Seller.
          </p>

          <div className="flex w-full flex-col gap-3">
            <Link
              className="flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-primary-container font-label text-label-md text-on-primary-container transition-colors duration-(--dur-enter) hover:bg-primary"
              href="/"
            >
              Ver planos pagos
              <Icon name="arrow_forward" size={18} />
            </Link>
            <Link
              className="flex h-12 w-full items-center justify-center rounded-lg border border-outline-variant bg-transparent font-label text-label-md text-on-surface-variant transition-colors duration-(--dur-enter) hover:bg-surface-container-high hover:text-on-surface"
              href="/login"
            >
              Entrar na minha conta
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
