import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { BrandMark } from "@/components/ui/brand-mark";
import { resolvePostLoginDestination } from "@/features/auth/post-login-destination";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "Entrar — Only Seller",
};

/**
 * JON-266 — login na linguagem do Only Seller (docs/design/only-seller-design.md): um formulário centralizado, até 420 px,
 * sobre fundo liso. Sem painel de marca, brilho ou vidro: quem chegou aqui quer entrar, e a promessa do produto fica no
 * site público. Só visual: nenhuma linha da lógica de autenticação ou de redirecionamento foi tocada.
 */
export default async function LoginPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  // Etapa 19 — mesmo destino automático do login bem-sucedido (nunca "/"
  // hardcoded), para quem já está autenticado e revisita /login.
  if (user) redirect(await resolvePostLoginDestination());

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-surface px-margin-mobile py-10">
      <div className="mb-8">
        <BrandMark />
      </div>
      <div className="w-full max-w-[420px]">
        <LoginForm />
      </div>
    </main>
  );
}
