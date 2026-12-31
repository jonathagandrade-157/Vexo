"use client";

import { useFormStatus } from "react-dom";
import { Icon } from "@/components/ui/icon";

/**
 * JON-260 — botão "Configurar minha loja" da tela do teste grátis. Dentro de
 * um <form action={startOnboardingAction}>: responde ao toque na hora
 * ("Abrindo…", desabilitado contra toque duplo) enquanto a ação grava e
 * redireciona.
 */
export function StartOnboardingButton() {
  const { pending } = useFormStatus();
  return (
    <button
      className="group flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent px-6 py-4 font-label text-label-md text-white transition-colors duration-(--dur-enter) hover:bg-accent-hover active:scale-[0.98] disabled:cursor-wait disabled:opacity-70"
      disabled={pending}
      type="submit"
    >
      <Icon name="storefront" size={24} />
      {pending ? "Abrindo…" : "Configurar minha loja"}
      {pending ? null : (
        <Icon name="arrow_forward" size={24} className="-ml-4 opacity-0 transition-[margin,opacity] duration-(--dur-slow) group-hover:ml-0 group-hover:opacity-100" />
      )}
    </button>
  );
}
