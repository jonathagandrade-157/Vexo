"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { completeOnboardingStepAction } from "@/features/onboarding/actions";

/**
 * D12.2 / JON-275 — "Publicar minha loja". Confirmar aqui é o que faz `recomputeOnboardingCompletion` (chamado dentro de
 * `completeOnboardingStepAction`) encontrar toda etapa `required` concluída e gravar `tenants.onboarding_completed_at`: a
 * publicação É o preenchimento desse campo, sem coluna nova. `resolveStorefrontTenant` não muda; ao preencher, a loja
 * passa a responder em `/loja/{slug}`.
 *
 * JON-275: sem tela intermediária de "Loja publicada!": o sucesso leva direto a `nextHref`, que o servidor escolhe
 * (cadastro do primeiro produto para a loja sem produtos; painel para quem já tem). Toque duplo envia uma vez só.
 */
export function PublishStoreButton({ nextHref }: { nextHref: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);

  async function handlePublish() {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await completeOnboardingStepAction("publicar");
      if (result.status === "error") {
        setError(result.message ?? "Não foi possível publicar sua loja. Tente novamente.");
        setPending(false);
        sending.current = false;
        return;
      }
      router.push(nextHref);
    } catch {
      setError("Sem resposta do servidor. Confira sua conexão e tente de novo.");
      setPending(false);
      sending.current = false;
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <p className="rounded-lg border border-line bg-raised px-4 py-2 font-body text-body-sm text-critical" role="alert">
          {error}
        </p>
      ) : null}
      <Button aria-disabled={pending || undefined} fullWidth icon="rocket_launch" onClick={handlePublish} type="button">
        {pending ? "Publicando…" : "Publicar minha loja"}
      </Button>
    </div>
  );
}
