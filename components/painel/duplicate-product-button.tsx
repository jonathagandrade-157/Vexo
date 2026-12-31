"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { buttonClassName } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { duplicateProductAction } from "@/features/products/duplicate-actions";

/**
 * JON-272 parte B — "Duplicar produto" na tela do produto. Cria o rascunho "<nome> (cópia)" e abre a cópia para editar
 * (o aviso de lá explica o que veio e o que ficou de fora). Toque duplo não cria duas cópias.
 */
export function DuplicateProductButton({ productId }: { productId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  function duplicate() {
    if (running.current) return;
    running.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await duplicateProductAction(productId);
        if (result.status === "error") {
          setError(result.message);
          return;
        }
        router.push(`/painel/produtos/${result.productId}/editar?copia=${productId}`);
      } catch {
        setError("Sem resposta do servidor. Confira a lista antes de tentar de novo.");
      } finally {
        running.current = false;
      }
    });
  }

  return (
    <>
      <button
        aria-disabled={pending || undefined}
        aria-label="Duplicar produto"
        className={buttonClassName({ variant: "secondary", className: "px-3 sm:px-5" })}
        data-testid="duplicate-product"
        onClick={duplicate}
        type="button"
      >
        <Icon name="content_copy" size={18} />
        <span className="hidden sm:inline">{pending ? "Duplicando…" : "Duplicar produto"}</span>
      </button>
      {error ? (
        <p className="basis-full font-body text-body-sm text-critical" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}
