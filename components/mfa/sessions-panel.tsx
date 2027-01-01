"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { signOutOthersAction } from "@/features/mfa/actions";
import type { ActiveSession } from "@/features/mfa/sessions";

/** K2/K11 — sessões abertas da conta e "Encerrar as outras" (a atual continua). */
export function SessionsPanel({ sessions }: { sessions: ActiveSession[] | null }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [ended, setEnded] = useState(false);

  function endOthers() {
    setMessage(null);
    startTransition(async () => {
      const result = await signOutOthersAction();
      if (result.status === "ok") {
        setEnded(true);
        setMessage({ kind: "ok", text: "As outras sessões foram encerradas." });
      } else setMessage({ kind: "error", text: result.message });
    });
  }

  const visible = sessions && ended ? sessions.filter((session) => session.current) : sessions;
  const others = visible ? visible.filter((session) => !session.current).length : null;

  return (
    <section aria-labelledby="sessions-title" className="space-y-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6" data-testid="sessions-panel">
      <div>
        <h2 className="font-headline text-headline-sm text-on-surface" id="sessions-title">
          Sessões ativas
        </h2>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">Onde sua conta está aberta agora. Não reconhece alguma? Encerre as outras e troque a senha.</p>
      </div>
      {visible === null ? (
        <p className="font-body text-body-sm text-on-surface-variant">A lista de aparelhos fica disponível depois da janela de manutenção. Você já pode encerrar as outras sessões.</p>
      ) : (
        <ul className="divide-y divide-line" data-testid="sessions-list">
          {visible.map((session) => (
            <li className="flex flex-wrap items-center justify-between gap-2 py-2" data-current={session.current ? "true" : "false"} key={session.id}>
              <span className="font-body text-body-md text-on-surface">{session.device}</span>
              <span className="font-body text-body-sm text-on-surface-variant">{session.current ? "Este aparelho · agora" : `Última atividade ${session.lastSeen}`}</span>
            </li>
          ))}
        </ul>
      )}
      {message ? (
        <p className={message.kind === "ok" ? "rounded-lg border border-success/30 bg-success-bg px-4 py-2 text-body-sm text-success" : "rounded-lg border border-error/30 bg-error-container/10 px-4 py-2 text-body-sm text-error"} data-testid="sessions-status" role={message.kind === "ok" ? "status" : "alert"}>
          {message.text}
        </p>
      ) : null}
      <Button data-testid="sessions-end-others" disabled={pending || others === 0} onClick={endOthers} variant="secondary">
        {pending ? "Encerrando…" : "Encerrar as outras sessões"}
      </Button>
    </section>
  );
}
