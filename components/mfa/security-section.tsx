import { EnrollGate } from "@/components/mfa/enroll-gate";
import { ManageMfaPanel } from "@/components/mfa/manage-panel";
import { SessionsPanel } from "@/components/mfa/sessions-panel";
import { getCurrentPlatformAdminIdentity } from "@/features/master/current-admin";
import { countRecoveryCodes } from "@/features/mfa/recovery-store";
import { listMySessions } from "@/features/mfa/sessions";
import { getMfaSession, isMfaAvailable, masterMfaRequired } from "@/features/mfa/state";

/** K2/K11 — bloco de 2FA + sessões das páginas "Segurança da conta" (lojista e master). */
export async function MfaSecuritySection({ area }: { area: "painel" | "master" }) {
  const session = await getMfaSession();
  if (!session) return null;
  const [available, sessions, isAdmin, required] = await Promise.all([isMfaAvailable(), listMySessions(), getCurrentPlatformAdminIdentity(), masterMfaRequired()]);
  const remaining = session.hasVerifiedFactor && available ? await countRecoveryCodes(session.userId) : null;
  const canDisable = !(isAdmin && required);

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="mfa-title" className="space-y-4" data-testid="mfa-section">
        <div>
          <h2 className="font-headline text-headline-sm text-on-surface" id="mfa-title">
            Verificação em duas etapas
          </h2>
          <p className="mt-1 font-body text-body-sm text-on-surface-variant" data-testid="mfa-status">
            {session.hasVerifiedFactor
              ? "Ativa: além da senha, pedimos o código do seu aplicativo autenticador."
              : area === "master"
                ? "Obrigatória para administradores. Ative com um aplicativo autenticador."
                : "Opcional. Ative para exigir um código do aplicativo autenticador a cada entrada."}
          </p>
        </div>
        {!available && !session.hasVerifiedFactor ? (
          <p className="rounded-lg border border-line bg-panel px-4 py-3 font-body text-body-sm text-fg-muted" data-testid="mfa-unavailable">
            A verificação em duas etapas fica disponível depois da janela de manutenção.
          </p>
        ) : (
          <EnrollGate
            continueHref={area === "master" ? "/master/seguranca" : "/painel/configuracoes/seguranca"}
            continueLabel="Concluir"
            enrolled={session.hasVerifiedFactor}
            enrolledView={<ManageMfaPanel canDisable={canDisable} remainingCodes={remaining} />}
          />
        )}
      </section>
      <SessionsPanel sessions={sessions} />
    </div>
  );
}
