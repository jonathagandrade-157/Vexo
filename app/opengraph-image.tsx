import { ImageResponse } from "next/og";

import { LOGO_GEOMETRY as G } from "@/components/brand/logo-geometry";

export const alt = "Only Seller — Venda no site e no balcão com um estoque só";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Cores da marca (JON-268): tinta clara sobre preto quente, etiqueta vermelha. Sem brilho nem degradê.
const BACKGROUND = "#0B090A";
const INK = "#FAF7F7";
const MUTED = "#BFB2B3";
const ACCENT = "#DF2E22";

export default function OpenGraphImage() {
  const [x, y, w, h] = G.fullViewBox;
  const height = 64;
  return new ImageResponse(
    (
      <div
        style={{
          background: BACKGROUND,
          color: INK,
          display: "flex",
          flexDirection: "column",
          fontFamily: "sans-serif",
          height: "100%",
          justifyContent: "space-between",
          overflow: "hidden",
          padding: "64px 72px",
          width: "100%",
        }}
      >
        <svg height={height} viewBox={`${x} ${y} ${w} ${h}`} width={(height * w) / h}>
          <path d={G.ringPath} fill={INK} fillRule="evenodd" />
          <path d={G.sPath} fill={INK} />
          <path d={G.tagPath} fill={ACCENT} fillRule="evenodd" />
          <path d={G.namePath} fill={INK} />
        </svg>

        <div style={{ display: "flex", flexDirection: "column", maxWidth: 900 }}>
          <div style={{ color: MUTED, display: "flex", fontSize: 24, marginBottom: 22 }}>
            Loja online, balcão e estoque
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              fontSize: 72,
              fontWeight: 700,
              letterSpacing: -3,
              lineHeight: 1.06,
            }}
          >
            <span>Venda no site e no balcão</span>
            <span>com um estoque só.</span>
          </div>
          <div style={{ color: MUTED, display: "flex", fontSize: 27, lineHeight: 1.4, marginTop: 26 }}>
            Pedidos, caixa, estoque e lucro por venda no mesmo painel.
          </div>
        </div>

        <div style={{ color: MUTED, display: "flex", fontSize: 20 }}>
          Vender • Controlar • Saber quanto sobrou • Organizar a equipe
        </div>
      </div>
    ),
    size,
  );
}
