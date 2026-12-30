import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { BrandMark } from "@/components/ui/brand-mark";
import { resolvePostLoginDestination } from "@/features/auth/post-login-destination";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { readSignupAccount } from "@/features/auth/pending-signup-cookie";
import { AccountStepForm, SignInLink, SignupSteps, StoreStepForm } from "./signup-form";

export const metadata: Metadata = {
  title: "Criar conta — Only Seller",
};

/**
 * Recreates `vexo_criar_conta_e_elegibilidade_trial` (Stitch) as a real,
 * functional screen — structure/tokens preserved 1:1, copy localized to
 * pt-BR to match the rest of the product (the export itself mixed English
 * labels with a Portuguese footer note).
 */
export default async function CadastroPage({ searchParams }: { searchParams: Promise<{ notice?: string; nova?: string }> }) {
  const { notice, nova } = await searchParams;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  // Etapa 19 — antes, qualquer usuário autenticado era mandado para "/"
  // incondicionalmente, o que impedia (bug real, já diagnosticado) uma
  // conta autenticada sem tenant nenhum (ex.: cadastro interrompido) de
  // usar o link "Criar minha loja" de /sem-loja para tentar de novo,
  // porque essa mesma checagem sempre a jogava de volta para a Landing
  // Page antes de chegar ao formulário. Agora só redireciona quando o
  // destino automático for outra rota — se a pessoa autenticada não tem
  // tenant, o destino é a própria /cadastro, então nada acontece e o
  // formulário renderiza normalmente (idempotente: nunca redireciona
  // para a página em que já está).
  if (user) {
    const destination = await resolvePostLoginDestination();
    if (destination !== "/cadastro") redirect(destination);
  }

  // JON-222 visual 4 (item B): etapa 2 para a conta com e-mail confirmado
  // (inclusive quem parou no meio e voltou entrando na conta) e, sem sessão,
  // para quem acabou de criar a conta e ainda vai confirmar o e-mail.
  const account = nova === "1" ? null : await readSignupAccount();
  const confirmed = Boolean(user?.email_confirmed_at);
  const pendingConfirmation = !user && account !== null;
  const step: 1 | 2 = confirmed || pendingConfirmation ? 2 : 1;
  const askTerms = confirmed && account?.userId !== user?.id;

  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-hidden">
      <header className="z-50 flex w-full justify-center px-margin-mobile py-8 lg:absolute lg:left-0 lg:top-0 lg:justify-start lg:px-margin-desktop">
        <BrandMark />
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-container-max flex-grow items-center justify-center p-margin-mobile md:p-margin-desktop">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center overflow-hidden opacity-30 mix-blend-screen"
        >
          <div className="h-[800px] w-[800px] -translate-y-1/4 transform rounded-full bg-primary-container opacity-20 blur-[150px]" />
        </div>

        <div className="relative z-10 w-full max-w-[480px]">
          <div className="mb-6 text-center lg:text-left">
            <h1 className="mb-2 font-headline text-headline-md text-on-surface">
              {step === 2 ? "Conclua o cadastro da sua loja" : "Crie sua conta"}
            </h1>
            <p className="font-body text-body-md text-on-surface-variant">
              {confirmed
                ? "Seu e-mail está confirmado. Falta só contar sobre a loja."
                : pendingConfirmation
                  ? // Neutro: com a confirmação ligada, o Auth pode responder a um e-mail já cadastrado como se a conta fosse nova (para não revelar que existe).
                    "Agora, os dados da loja; depois, confirme pelo link enviado ao seu e-mail. Se este e-mail já tiver conta, nenhum link chega: entre com sua senha."
                  : "Comece com e-mail e senha. Os dados da loja vêm na próxima etapa."}
            </p>
          </div>

          <SignupSteps current={step} />

          {notice === "enrollment_retry" ? <p role="alert" className="mb-4 text-error">Não foi possível concluir o cadastro. Confirme os dados abaixo para tentar novamente.</p> : null}
          {step === 2 ? <StoreStepForm askTerms={askTerms} pendingConfirmation={pendingConfirmation} /> : <AccountStepForm />}
          {!user ? <SignInLink /> : null}
        </div>
      </main>
    </div>
  );
}
