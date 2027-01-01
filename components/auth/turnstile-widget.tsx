"use client";

import { useEffect, useRef, useState } from "react";

import { TURNSTILE_RESPONSE_FIELD, TURNSTILE_SCRIPT_URL, turnstileSiteKey } from "@/lib/security/turnstile";

interface TurnstileRenderOptions {
  sitekey: string;
  action: string;
  theme: "auto" | "light" | "dark";
  size: "normal" | "flexible" | "compact";
  language: string;
  "response-field-name": string;
  /** "always" mostra o desafio; o padrão do painel do Turnstile segue valendo sem isto. */
  appearance?: "always" | "execute" | "interaction-only";
  callback: () => void;
  "error-callback": () => void;
}

interface TurnstileApi {
  render(container: HTMLElement, options: TurnstileRenderOptions): string | undefined;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null;

/** Carrega o script uma única vez por página, só quando um widget aparece. */
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile_unavailable")));
    script.onerror = () => {
      scriptPromise = null;
      script.remove();
      reject(new Error("turnstile_load_failed"));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/**
 * Widget Turnstile dentro de um `<form>`: o próprio Turnstile cria o campo
 * oculto `cf-turnstile-response`, enviado junto com o formulário à Server
 * Action. Tokens valem uma vez só, então `resetSignal` (o estado devolvido
 * pela action) pede um token novo a cada resposta. Sem site key
 * configurada, não renderiza nada.
 */
export function TurnstileWidget({ action, resetSignal, challenge = false }: { action: string; resetSignal?: unknown; challenge?: boolean }) {
  const siteKey = turnstileSiteKey();
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !containerRef.current) return;
        widgetIdRef.current =
          api.render(containerRef.current, {
            sitekey: siteKey,
            action,
            theme: "auto",
            size: "flexible",
            language: "pt-br",
            "response-field-name": TURNSTILE_RESPONSE_FIELD,
            ...(challenge ? { appearance: "always" as const } : {}),
            callback: () => setFailed(false),
            "error-callback": () => setFailed(true),
          }) ?? null;
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      const id = widgetIdRef.current;
      widgetIdRef.current = null;
      if (id) window.turnstile?.remove(id);
    };
  }, [siteKey, action, challenge]);

  useEffect(() => {
    const id = widgetIdRef.current;
    if (id) window.turnstile?.reset(id);
  }, [resetSignal]);

  if (!siteKey) return null;

  return (
    <div className="relative space-y-2">
      <div ref={containerRef} className="min-h-[65px]" data-testid="turnstile-widget" />
      {failed ? (
        <p className="text-body-sm text-error" role="alert">
          Não foi possível carregar a verificação de segurança. Recarregue a página e, se usar bloqueador de anúncios,
          libere este site.
        </p>
      ) : null}
    </div>
  );
}
