"use client";

import NumberFlow from "@number-flow/react";

import { numberTiming } from "./motion-timing";

/** Só este arquivo importa o NumberFlow: `animated-number.tsx` o carrega sob demanda (fora do JavaScript inicial). */
export default function Flow({
  value,
  animated,
  currency,
}: {
  value: number;
  animated: boolean;
  currency: boolean;
}) {
  return (
    <NumberFlow
      animated={animated}
      format={currency ? { style: "currency", currency: "BRL" } : { maximumFractionDigits: 0 }}
      locales="pt-BR"
      value={value}
      {...numberTiming()}
    />
  );
}
