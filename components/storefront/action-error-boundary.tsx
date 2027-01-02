"use client";

import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Mensagem mostrada quando a Action não teve resposta (conexão caiu). */
  message: string;
}

interface State {
  /** Chave do formulário: muda a cada falha para remontá-lo limpo (useActionState volta ao inicial). */
  key: number;
  failed: boolean;
  error: unknown;
}

let failures = 0;

function isNextControlFlow(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && (digest.startsWith("NEXT_REDIRECT") || digest.startsWith("NEXT_HTTP_ERROR_FALLBACK"));
}

/**
 * JON-222 etapa 9 — falha de conexão numa Action de formulário. A Action
 * rejeitada sobe para o React; sem um limite local, a página inteira caía
 * na tela de erro. Este limite remonta só o formulário e mostra a
 * mensagem com nova tentativa. A Action continua passada direto ao
 * useActionState, então o envio sem JavaScript (progressive enhancement)
 * segue funcionando. Redirecionamentos do Next são relançados.
 */
export class ActionErrorBoundary extends Component<Props, State> {
  override state: State = { key: 0, failed: false, error: null };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    failures += 1;
    return { failed: true, error, key: failures };
  }

  override render() {
    if (this.state.failed && isNextControlFlow(this.state.error)) throw this.state.error;
    return (
      <div
        onSubmitCapture={() => {
          if (this.state.failed) this.setState({ failed: false, error: null });
        }}
      >
        <div key={this.state.key}>{this.props.children}</div>
        {this.state.failed ? (
          <p className="mt-1 font-body text-body-sm text-error" role="alert">
            {this.props.message}
          </p>
        ) : null}
      </div>
    );
  }
}
