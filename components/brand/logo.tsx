import { LOGO_GEOMETRY as G } from "./logo-geometry";

/**
 * Marca da Only Seller (JON-268). Os caminhos vêm de `logo-geometry.ts`, gerado por
 * `scripts/marca/gerar_marca.py`; a construção e os cuidados estão em `docs/marca.md`.
 *
 * - O, S e nome usam `var(--logo-ink, currentColor)`: seguem o tema claro ou escuro sem recarregar.
 * - A etiqueta usa `var(--logo-accent, #DF2E22)`: sempre o vermelho da marca, não segue a paleta de destaque do painel (JON-266 J).
 * - `variant="auto"` mostra o logo completo a partir de 400 px de largura de tela e só o monograma
 *   abaixo disso. Os dois SVGs são decorativos; o nome acessível fica no invólucro.
 * - Nunca: `filter: invert()`, O ou S em vermelho, degradê, sombra, brilho, esticar ou inclinar.
 */
export type LogoVariant = "auto" | "full" | "mark";

const INK = { fill: "var(--logo-ink, currentColor)" } as const;
const ACCENT = { fill: "var(--logo-accent, #DF2E22)" } as const;

/** Até cerca de 24 px de altura o respiro do recorte do O é maior (versão pequena). */
const SMALL_MARK_MAX_HEIGHT = 24;

function Svg({ viewBox, height, small, withName }: { viewBox: readonly [number, number, number, number]; height: number; small: boolean; withName: boolean }) {
  const [x, y, w, h] = viewBox;
  return (
    <svg aria-hidden="true" focusable="false" height={height} viewBox={`${x} ${y} ${w} ${h}`} width={Math.round((height * w * 100) / h) / 100}>
      <path d={small ? G.ringPathSmall : G.ringPath} fillRule="evenodd" style={INK} />
      <path d={G.sPath} style={INK} />
      <path d={G.tagPath} fillRule="evenodd" style={ACCENT} />
      {withName ? <path d={G.namePath} style={INK} /> : null}
    </svg>
  );
}

export function Logo({ variant = "auto", height = 28, className = "", label = "Only Seller" }: { variant?: LogoVariant; height?: number; className?: string; label?: string }) {
  const small = height <= SMALL_MARK_MAX_HEIGHT;
  const full = <Svg height={height} small={small} viewBox={G.fullViewBox} withName />;
  const mark = <Svg height={height} small={small} viewBox={small ? G.smallViewBox : G.markViewBox} withName={false} />;
  return (
    <span aria-label={label} className={`inline-flex shrink-0 items-center text-on-surface ${className}`} data-testid="brand-logo" role="img">
      {variant === "full" ? full : null}
      {variant === "mark" ? mark : null}
      {variant === "auto" ? (
        <>
          <span className="hidden min-[400px]:inline-flex">{full}</span>
          <span className="inline-flex min-[400px]:hidden">{mark}</span>
        </>
      ) : null}
    </span>
  );
}
