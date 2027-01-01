"use client";

import { useState, type ReactNode } from "react";

import { EnrollPanel } from "@/components/mfa/enroll-panel";

/**
 * K2 — ativar muda a sessão (aal2), e o servidor re-renderiza a página logo depois do código certo. Sem isto, a tela de
 * ativação sumiria antes de a pessoa ver os códigos de recuperação. Quem CHEGOU sem o 2FA continua vendo o assistente até
 * concluir (o link de conclusão recarrega a página de verdade); quem chegou com ele ativo vê `enrolledView`.
 */
export function EnrollGate({ enrolled, continueHref, continueLabel, enrolledView }: { enrolled: boolean; continueHref: string; continueLabel: string; enrolledView: ReactNode }) {
  const [enrolledOnArrival] = useState(enrolled);
  return enrolledOnArrival ? <>{enrolledView}</> : <EnrollPanel continueHref={continueHref} continueLabel={continueLabel} />;
}
