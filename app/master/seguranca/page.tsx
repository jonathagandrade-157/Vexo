import type { Metadata } from "next";

import { ChangePasswordPanel } from "@/components/auth/change-password-panel";
import { MfaSecuritySection } from "@/components/mfa/security-section";

export const metadata: Metadata = { title: "Segurança da conta — Only Seller Master" };

/** K0 — troca de senha do administrador logado. Os outros administradores são avisados por e-mail. */
export default function MasterSegurancaPage() {
  return (
    <div className="master-page-in mx-auto flex max-w-[900px] flex-col gap-6">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Segurança da conta</h1>
        <p className="mt-1 font-body text-body-md text-on-surface-variant">
          Troque sua senha. As outras sessões abertas são encerradas e os outros administradores são avisados por e-mail.
        </p>
      </div>
      <ChangePasswordPanel />
      <MfaSecuritySection area="master" />
    </div>
  );
}
