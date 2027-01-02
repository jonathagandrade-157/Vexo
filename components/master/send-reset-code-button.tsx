"use client";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import type { UnlockAccessState } from "@/features/master/lockout-actions";

/**
 * K0 — "Enviar código de redefinição" (MASTER). O código vai por e-mail ao
 * proprietário; o master nunca o vê nem define a senha.
 */
export function SendResetCodeButton({ label, action }: { label: string; action: () => Promise<UnlockAccessState> }) {
  return (
    <span data-testid="send-reset-code">
      <ConfirmDialog
        confirmLabel="Enviar código"
        description={`Enviamos por e-mail um código de 6 dígitos para ${label}, válido por 10 minutos. Você não vê o código nem define a senha. Isso fica registrado.`}
        onConfirm={action}
        successMessage="Código enviado por e-mail."
        title="Enviar código de redefinição"
        trigger={
          <span className="inline-flex min-h-11 items-center rounded-lg border border-outline-variant/50 px-4 font-label text-label-md text-on-surface transition-colors hover:border-tertiary/50">
            Enviar código de redefinição
          </span>
        }
      />
    </span>
  );
}
