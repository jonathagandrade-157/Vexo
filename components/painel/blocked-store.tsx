import { z } from "zod";

/**
 * Tela do painel para loja suspensa ou excluída (JON-222 visual 5, parte D).
 * Só o que é verdade no código: suspender muda apenas `tenants.status`
 * (update_tenant_status), não apaga nada e pode ser revertido; a RLS de
 * tenants esconde a loja do visitante (resolveStorefrontTenant e
 * resolve-tenant-by-host dão "não encontrada"), então não há compra. O
 * motivo não é guardado, então não é mostrado. O contato só aparece quando
 * houver um configurado (VEXO_SUPPORT_EMAIL); sem ele, nenhum "fale com o
 * suporte" sem canal.
 */
export function supportEmail(raw = process.env.VEXO_SUPPORT_EMAIL): string | null {
  const value = raw?.trim();
  return value && z.string().email().safeParse(value).success ? value : null;
}

export function BlockedStore({ status }: { status: "suspended" | "deleted" }) {
  const email = supportEmail();
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-margin-mobile text-center md:p-margin-desktop" data-testid="blocked-store">
      <span aria-hidden="true" className="material-symbols-outlined text-4xl text-error">
        block
      </span>
      <div className="flex max-w-[440px] flex-col gap-2">
        <h1 className="font-headline text-headline-sm text-on-surface">{status === "deleted" ? "Esta loja foi excluída" : "Esta loja está suspensa"}</h1>
        {status === "suspended" ? (
          <>
            <p className="font-body text-body-md text-on-surface-variant">
              Enquanto ela estiver suspensa, os clientes não conseguem abrir a loja nem fazer pedidos, e o painel fica fechado.
            </p>
            <p className="font-body text-body-md text-on-surface-variant">
              Produtos, pedidos e demais dados continuam guardados e voltam como estavam quando a loja for reativada.
            </p>
          </>
        ) : (
          <p className="font-body text-body-md text-on-surface-variant">O acesso ao painel desta loja não está disponível.</p>
        )}
        {email ? (
          <p className="font-body text-body-md text-on-surface-variant" data-testid="blocked-store-contact">
            Contato:{" "}
            <a className="font-semibold text-primary underline" href={`mailto:${email}`}>
              {email}
            </a>
          </p>
        ) : null}
      </div>
    </div>
  );
}
