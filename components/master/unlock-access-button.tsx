"use client";

import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import type { UnlockAccessState } from "@/features/master/lockout-actions";

/**
 * K0 — "Desbloquear acesso": pede confirmação explícita e chama a ação já
 * ligada à conta (a Server Action só vale para MASTER; quem não é MASTER
 * nem recebe o botão). Depois de desbloquear, a página recarrega o estado.
 */
export function UnlockAccessButton({
  label,
  action,
  testId = "unlock-access",
}: {
  /** Nome da conta, só para o texto da confirmação. */
  label: string;
  action: () => Promise<UnlockAccessState>;
  testId?: string;
}) {
  const router = useRouter();
  return (
    <span data-testid={testId}>
      <ConfirmDialog
        confirmLabel="Desbloquear"
        description={`O acesso de ${label} volta agora e a contagem de tentativas erradas zera. Isso fica registrado.`}
        onConfirm={action}
        onConfirmed={() => router.refresh()}
        successMessage="Acesso desbloqueado."
        title="Desbloquear acesso"
        trigger={
          <span className="inline-flex min-h-11 items-center rounded-lg border border-outline-variant/50 px-4 font-label text-label-md text-on-surface transition-colors hover:border-tertiary/50">
            Desbloquear acesso
          </span>
        }
      />
    </span>
  );
}
