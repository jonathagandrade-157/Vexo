"use client";

import { useFormStatus } from "react-dom";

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
      className="group flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent px-6 py-4 font-label text-label-md text-white transition-all duration-200 hover:bg-accent-hover active:scale-[0.98] disabled:cursor-wait disabled:opacity-70"
      disabled={pending}
      type="submit"
    >
      <span aria-hidden className="material-symbols-outlined">
        storefront
      </span>
      {pending ? "Abrindo…" : "Configurar minha loja"}
      {pending ? null : (
        <span
          aria-hidden
          className="material-symbols-outlined -ml-4 opacity-0 transition-all duration-300 group-hover:ml-0 group-hover:opacity-100"
        >
          arrow_forward
        </span>
      )}
    </button>
  );
}
