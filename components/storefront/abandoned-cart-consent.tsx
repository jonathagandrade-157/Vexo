"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

import { registerAbandonedCartAction } from "@/features/abandoned-carts/actions";
import { CONSENT_TEXT } from "@/features/abandoned-carts/core";

const DEBOUNCE_MS = 700;

type Feedback = "idle" | "saved" | "off" | "waiting";

/**
 * K5 — aceite do lembrete de carrinho. Começa DESMARCADO e nada é guardado até a pessoa marcar. Marcado, guarda o carrinho com o
 * e-mail/WhatsApp que ela digitou (o servidor confere o dono do carrinho pelo cookie e o plano da loja). Desmarcar apaga.
 * A caixa não tem `name`: não viaja com o pedido, que segue exatamente como era.
 */
export function AbandonedCartConsent({ storeSlug }: { storeSlug: string }) {
  const id = useId();
  const statusId = `${id}-status`;
  const boxRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [checked, setChecked] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>("idle");

  const sync = useCallback(
    (consent: boolean) => {
      const form = boxRef.current?.form;
      if (!form) return;
      const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "";
      void registerAbandonedCartAction(storeSlug, { consent, email: value("customerEmail"), phone: value("customerPhone") }).then((result) => {
        if (!consent) setFeedback("off");
        else setFeedback(result.status === "stored" ? "saved" : "waiting");
      });
    },
    [storeSlug],
  );

  // Marcado: reenvia quando e-mail ou telefone mudam (ao sair do campo), sem bater no servidor a cada tecla.
  useEffect(() => {
    const form = boxRef.current?.form;
    if (!form || !checked) return;
    const onFocusOut = (event: Event) => {
      const name = (event.target as HTMLInputElement | null)?.name;
      if (name !== "customerEmail" && name !== "customerPhone") return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => sync(true), DEBOUNCE_MS);
    };
    form.addEventListener("focusout", onFocusOut);
    return () => {
      form.removeEventListener("focusout", onFocusOut);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [checked, sync]);

  return (
    <div className="flex flex-col gap-1" data-testid="abandoned-cart-consent">
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1" htmlFor={id}>
        <input
          aria-describedby={statusId}
          checked={checked}
          className="mt-0.5 h-5 w-5 flex-shrink-0 cursor-pointer accent-[var(--store-primary)]"
          id={id}
          onChange={(event) => {
            setChecked(event.target.checked);
            setFeedback(event.target.checked ? "waiting" : "idle");
            sync(event.target.checked);
          }}
          ref={boxRef}
          type="checkbox"
        />
        <span className="font-body text-body-sm text-on-surface">{CONSENT_TEXT}</span>
      </label>
      <p aria-live="polite" className="pl-8 font-body text-body-sm text-on-surface-variant" id={statusId} role="status">
        {feedback === "saved" ? "Combinado. Guardamos seu carrinho para lembrar você." : null}
        {feedback === "off" ? "Tudo certo. Não guardamos nada." : null}
        {feedback === "waiting" ? "Preencha seu e-mail ou WhatsApp acima para ativar o lembrete." : null}
      </p>
    </div>
  );
}
