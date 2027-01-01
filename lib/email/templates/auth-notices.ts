/**
 * K0 — avisos de segurança da conta. Templates puros (sem I/O), no mesmo
 * estilo do e-mail de pedido. Nunca levam senha, código ou link de acesso.
 */
export interface AuthNoticeEmail {
  subject: string;
  html: string;
}

function page(title: string, paragraphs: string[]): string {
  return `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#111;">
  <h2 style="margin:0 0 16px;">${title}</h2>
  ${paragraphs.map((text) => `<p style="line-height:1.5;margin:0 0 12px;">${text}</p>`).join("\n  ")}
</div>`;
}

export function accountLockedEmail(): AuthNoticeEmail {
  return {
    subject: "Detectamos tentativas erradas de entrar na sua conta",
    html: page("Detectamos tentativas erradas", [
      "Houve 3 tentativas seguidas de entrar na sua conta com a senha errada. Por segurança, o acesso por senha ficou bloqueado por um tempo.",
      "Se foi você, espere o bloqueio passar ou use “Esqueceu sua senha?” na tela de entrada: o código que enviamos por e-mail desbloqueia a conta.",
      "Se não foi você, troque sua senha agora pela mesma opção.",
    ]),
  };
}

export function masterLockedEmail(): AuthNoticeEmail {
  return {
    subject: "Conta de administrador bloqueada por tentativas erradas",
    html: page("Conta de administrador bloqueada", [
      "Outra conta de administrador da Only Seller teve 3 tentativas seguidas de senha errada e ficou bloqueada. O registro está na auditoria da plataforma.",
      "Nenhuma ação é necessária se a pessoa reconhece a tentativa. Caso contrário, investigue pelo painel master.",
    ]),
  };
}

export function passwordChangedEmail(): AuthNoticeEmail {
  return {
    subject: "Sua senha foi alterada",
    html: page("Sua senha foi alterada", [
      "A senha da sua conta acabou de ser alterada e as outras sessões abertas foram encerradas.",
      "Se não foi você, use “Esqueceu sua senha?” na tela de entrada e, se precisar, fale com o suporte.",
    ]),
  };
}

export function recoveryCodeEmail(code: string): AuthNoticeEmail {
  return {
    subject: "Seu código para redefinir a senha",
    html: page("Código para redefinir a senha", [
      `Seu código é <strong style="font-size:22px;letter-spacing:4px;">${code.replace(/[^0-9]/g, "")}</strong>.`,
      "Ele vale por 10 minutos e só pode ser usado uma vez. Não compartilhe com ninguém.",
    ]),
  };
}

export function masterPasswordChangedEmail(): AuthNoticeEmail {
  return {
    subject: "Senha de administrador alterada",
    html: page("Senha de administrador alterada", [
      "Outra conta de administrador da Only Seller acabou de trocar a própria senha e encerrou as demais sessões dela.",
      "Nenhuma ação é necessária se a troca é esperada. Caso contrário, investigue pelo painel master.",
    ]),
  };
}

export type MfaNoticeKind = "enabled" | "disabled" | "recovery_used" | "recovery_regenerated" | "others_signed_out";

const MFA_NOTICE: Record<MfaNoticeKind, { subject: string; title: string; text: string }> = {
  enabled: { subject: "A verificação em duas etapas foi ativada", title: "Verificação em duas etapas ativada", text: "A verificação em duas etapas (aplicativo autenticador) foi ativada na sua conta." },
  disabled: { subject: "A verificação em duas etapas foi desativada", title: "Verificação em duas etapas desativada", text: "A verificação em duas etapas foi desativada na sua conta." },
  recovery_used: { subject: "Um código de recuperação do 2FA foi usado", title: "Código de recuperação usado", text: "Um código de recuperação foi usado para entrar na sua conta. Por segurança, a verificação em duas etapas foi removida e as outras sessões foram encerradas: ative-a de novo no próximo acesso." },
  recovery_regenerated: { subject: "Novos códigos de recuperação do 2FA", title: "Códigos de recuperação renovados", text: "Novos códigos de recuperação foram gerados para a sua conta. Os anteriores deixaram de valer." },
  others_signed_out: { subject: "Suas outras sessões foram encerradas", title: "Outras sessões encerradas", text: "As outras sessões abertas na sua conta foram encerradas a seu pedido." },
};

/** K2 — aviso de mudança no 2FA da própria conta. Nunca leva código, segredo ou link de acesso. */
export function mfaNoticeEmail(kind: MfaNoticeKind): AuthNoticeEmail {
  const notice = MFA_NOTICE[kind];
  return { subject: notice.subject, html: page(notice.title, [notice.text, "Se não foi você, troque sua senha agora e fale com o suporte da Only Seller."]) };
}

/** Outro administrador desativou ou recuperou o 2FA: os demais MASTER/suporte são avisados (sem dados da pessoa além do fato). */
export function masterMfaChangedEmail(): AuthNoticeEmail {
  return {
    subject: "Um administrador mudou o 2FA da própria conta",
    html: page("Mudança de 2FA de administrador", [
      "Uma conta de administrador da Only Seller desativou a verificação em duas etapas ou usou um código de recuperação. O registro está na auditoria da plataforma.",
      "Nenhuma ação é necessária se a pessoa reconhece a mudança. Caso contrário, investigue pelo painel master.",
    ]),
  };
}
