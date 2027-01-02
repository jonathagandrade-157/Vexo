"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";

import { buttonClassName } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { deleteAbandonedCartAction, markReminderOpenedAction } from "@/features/abandoned-carts/actions";
import { buildReminderWhatsappLink } from "@/features/abandoned-carts/core";

export interface AbandonedCartRowData {
  id: string;
  email: string | null;
  phone: string | null;
  itemsSummary: string;
  totalLabel: string;
  whenLabel: string;
  remindedLabel: string | null;
  message: string;
}

/**
 * Uma linha da lista. "Lembrar pelo WhatsApp" abre o editor da mensagem (já com o link de retomada) e só então o wa.me: quem
 * manda é a pessoa da loja, no próprio WhatsApp. Nada é enviado por aqui.
 */
export function AbandonedCartRow({ row, canAct }: { row: AbandonedCartRowData; canAct: boolean }) {
  const router = useRouter();
  const editorId = useId();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState(row.message);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const link = buildReminderWhatsappLink(row.phone, message);

  const run = (action: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        setError(null);
        router.refresh();
      } else setError(result.error);
    });

  return (
    <li className="flex flex-col gap-3 rounded-panel border border-line bg-panel p-4" data-testid="abandoned-cart-row">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="break-words font-body text-body-md text-fg" data-testid="abandoned-cart-contact">
            {row.email ?? "Sem e-mail"}
            {row.phone ? <span className="text-fg-muted"> · {formatPhone(row.phone)}</span> : null}
          </p>
          <p className="font-body text-body-sm text-fg-muted">{row.itemsSummary}</p>
        </div>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <p className="font-headline text-headline-sm text-fg">{row.totalLabel}</p>
          <p className="font-body text-body-sm text-fg-muted">Parou {row.whenLabel}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {row.remindedLabel ? <StatusBadge tone="brand">Lembrado {row.remindedLabel}</StatusBadge> : null}
        {canAct && link ? (
          <button
            aria-controls={editorId}
            aria-expanded={open}
            className={buttonClassName({ variant: "secondary" })}
            onClick={() => setOpen((v) => !v)}
            type="button"
          >
            Lembrar pelo WhatsApp
          </button>
        ) : null}
        {!row.phone ? <p className="font-body text-body-sm text-fg-muted">Sem WhatsApp informado: só há e-mail para este carrinho.</p> : null}
        {canAct ? (
          confirmingDelete ? (
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-body text-body-sm text-fg">Apagar os dados deste carrinho?</span>
              <button className={buttonClassName({ variant: "secondary" })} disabled={pending} onClick={() => run(() => deleteAbandonedCartAction(row.id))} type="button">
                Sim, apagar
              </button>
              <button className={buttonClassName({ variant: "ghost" })} onClick={() => setConfirmingDelete(false)} type="button">
                Cancelar
              </button>
            </span>
          ) : (
            <button className={buttonClassName({ variant: "ghost" })} onClick={() => setConfirmingDelete(true)} type="button">
              Apagar dados
            </button>
          )
        ) : null}
      </div>

      {open && link ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-raised p-3" id={editorId}>
          <label className="font-label text-label-md text-fg" htmlFor={`${editorId}-msg`}>
            Mensagem (você pode editar antes de abrir o WhatsApp)
          </label>
          <textarea
            className="min-h-32 w-full rounded-lg border border-line bg-panel p-3 font-body text-body-sm text-fg"
            id={`${editorId}-msg`}
            onChange={(event) => setMessage(event.target.value)}
            value={message}
          />
          <div className="flex flex-wrap items-center gap-3">
            <a
              className={buttonClassName({ variant: "primary" })}
              data-testid="abandoned-cart-whatsapp"
              href={link}
              onClick={() => run(() => markReminderOpenedAction(row.id))}
              rel="noopener noreferrer"
              target="_blank"
            >
              Abrir o WhatsApp<span className="sr-only"> (abre em outra aba)</span>
            </a>
            <p className="font-body text-body-sm text-fg-muted">O link da mensagem refaz o carrinho com o preço e o estoque de hoje e vale por 7 dias.</p>
          </div>
        </div>
      ) : null}
      {error ? (
        <p className="font-body text-body-sm text-critical" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

function formatPhone(normalized: string): string {
  const national = normalized.startsWith("55") ? normalized.slice(2) : normalized;
  const ddd = national.slice(0, 2);
  const rest = national.slice(2);
  const split = rest.length === 9 ? 5 : 4;
  return `(${ddd}) ${rest.slice(0, split)}-${rest.slice(split)}`;
}
