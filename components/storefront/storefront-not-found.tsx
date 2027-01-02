import { IconCore as Icon } from "@/components/ui/icon-core";

/**
 * Estado 1 (arquitetura §6 Etapa 6) — sem shell/header de loja nenhuma:
 * não há nome, nem qualquer outro dado de tenant para mostrar (o slug
 * não resolveu, ou resolveu para uma loja suspensa/excluída — o
 * visitante nunca sabe qual dos dois, `resolveStorefrontTenant` já
 * unifica isso num único `not_found`).
 */
export function StorefrontNotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 p-margin-mobile text-center md:p-margin-desktop">
      <Icon name="storefront" size={40} className="text-on-surface-variant" />
      <div className="flex max-w-[440px] flex-col gap-2">
        <h1 className="font-headline text-headline-md text-on-surface">Esta loja não está disponível</h1>
        <p className="font-body text-body-md text-on-surface-variant">
          Confira o endereço e tente de novo. Se você recebeu este link de uma loja, peça a ela o endereço atualizado.
        </p>
      </div>
    </div>
  );
}
