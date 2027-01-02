import { Logo } from "@/components/brand/logo";

/** Marca nas telas de entrada, cabeçalhos e rodapés (JON-268): logo completo, só o monograma abaixo de 400 px. */
export function BrandMark({ compact = false }: { compact?: boolean }) {
  return <Logo height={compact ? 24 : 28} />;
}
