"use client";

import NumberFlow from "@number-flow/react";
import { useEffect, useRef, useState } from "react";

import { numberTiming } from "./motion-timing";

/**
 * JON-266 (parte B) — número que rola até o novo valor (NumberFlow, MIT, 5,7 KB gzip).
 *
 * Regras de movimento do produto (docs/design/only-seller-design.md):
 *  - o texto legível fica no DOM (`sr-only`), então leitor de tela, busca por texto e teste não dependem da animação;
 *  - ação repetida não anima: se o valor mudar de novo antes de `quietMs`, a troca é imediata (bipe do código de barras
 *    no PDV soma itens em sequência e o total não pode ficar rodando atrás do operador);
 *  - com `prefers-reduced-motion` o NumberFlow já troca na hora.
 */
const QUIET_MS = 1000;

/**
 * Ação repetida não anima. O instante da última mudança fica numa ref lida só em manipulador de evento de DOM e em efeito
 * (nunca na renderização): o efeito marca `animated = false` quando a mudança nova chega antes de `quietMs`, e o NumberFlow
 * recebe esse valor já na renderização seguinte. A primeira mudança de cada rajada anima; as seguintes não.
 */
function useQuietChange(value: number, quietMs: number) {
  const lastChange = useRef(0);
  const previous = useRef(value);
  const [animated, setAnimated] = useState(true);
  useEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    const now = Date.now();
    const quiet = now - lastChange.current >= quietMs;
    lastChange.current = now;
    setAnimated(quiet);
  }, [value, quietMs]);
  return animated;
}

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

/** Valor em reais a partir de centavos, com o texto legível ao lado da animação. */
export function AnimatedMoney({
  cents,
  className,
  testId,
  quietMs = QUIET_MS,
}: {
  cents: number;
  className?: string;
  testId?: string;
  quietMs?: number;
}) {
  const animated = useQuietChange(cents, quietMs);
  return (
    <span className={className} data-testid={testId}>
      <span className="sr-only">{BRL.format(cents / 100)}</span>
      <span aria-hidden="true">
        <NumberFlow animated={animated} format={{ style: "currency", currency: "BRL" }} locales="pt-BR" value={cents / 100} {...numberTiming()} />
      </span>
    </span>
  );
}

/** Contagem inteira (itens no carrinho, pedidos, lojas). `text` é o que o leitor de tela anuncia no lugar do número cru. */
export function AnimatedCount({
  value,
  className,
  testId,
  text,
  quietMs = QUIET_MS,
}: {
  value: number;
  className?: string;
  testId?: string;
  text?: string;
  quietMs?: number;
}) {
  const animated = useQuietChange(value, quietMs);
  return (
    <span className={className} data-testid={testId}>
      <span className="sr-only">{text ?? String(value)}</span>
      <span aria-hidden="true">
        <NumberFlow animated={animated} format={{ maximumFractionDigits: 0 }} locales="pt-BR" value={value} {...numberTiming()} />
      </span>
    </span>
  );
}
