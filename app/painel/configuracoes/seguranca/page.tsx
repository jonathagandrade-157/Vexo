import type { Metadata } from "next";
import Link from "next/link";

import { ChangePasswordPanel } from "@/components/auth/change-password-panel";
import { MfaSecuritySection } from "@/components/mfa/security-section";

export const metadata: Metadata = { title: "Segurança da conta" };

/** K0 — troca de senha com a sessão aberta. Vale para qualquer membro logado: a conta é sempre a da sessão. */
export default function SegurancaPage() {
  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-6">
      <div>
        <Link className="font-label text-label-md text-primary" href="/painel/configuracoes">
          ← Configurações
        </Link>
        <h1 className="mt-2 font-headline text-headline-md text-on-surface">Segurança da conta</h1>
        <p className="mt-2 font-body text-body-sm text-on-surface-variant">
          Troque sua senha. As outras sessões abertas são encerradas e você recebe um aviso por e-mail.
        </p>
      </div>
      <ChangePasswordPanel />
      <MfaSecuritySection area="painel" />
    </div>
  );
}
