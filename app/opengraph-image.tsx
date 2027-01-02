import { ImageResponse } from "next/og";

import { BRAND_COLORS } from "@/lib/brand/colors";

export const alt = "VEXO — Sua loja online, do seu jeito";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          background: BRAND_COLORS.night,
          color: BRAND_COLORS.paper,
          display: "flex",
          flexDirection: "column",
          fontFamily: "sans-serif",
          height: "100%",
          justifyContent: "space-between",
          overflow: "hidden",
          padding: "64px 72px",
          position: "relative",
          width: "100%",
        }}
      >

        <div style={{ alignItems: "center", display: "flex", fontSize: 34, fontWeight: 700 }}>
          <span
            style={{
              background: BRAND_COLORS.paper,
              height: 22,
              marginRight: 16,
              transform: "rotate(45deg)",
              width: 22,
            }}
          />
          VEXO
        </div>

        <div style={{ display: "flex", flexDirection: "column", maxWidth: 900 }}>
          <div style={{ color: BRAND_COLORS.mutedOnNight, display: "flex", fontSize: 22, marginBottom: 22 }}>
            E-COMMERCE PARA OPERAR COM CLAREZA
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
            <span>Sua loja online,</span>
            <span>do seu jeito.</span>
          </div>
          <div style={{ color: BRAND_COLORS.mutedOnNight, display: "flex", fontSize: 27, lineHeight: 1.4, marginTop: 26 }}>
            Catálogo, pedidos, pagamentos e entrega em um único painel.
          </div>
        </div>

        <div style={{ color: BRAND_COLORS.mutedOnNight, display: "flex", fontSize: 20 }}>
          Crie sua loja • Personalize • Publique • Venda
        </div>
      </div>
    ),
    size,
  );
}
