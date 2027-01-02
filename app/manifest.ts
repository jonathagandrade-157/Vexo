import type { MetadataRoute } from "next";

import { BRAND_COLORS } from "@/lib/brand/colors";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "VEXO — Loja online",
    short_name: "VEXO",
    description: "Crie e gerencie sua loja online em um único painel.",
    start_url: "/",
    display: "standalone",
    background_color: BRAND_COLORS.night,
    theme_color: BRAND_COLORS.ink,
    lang: "pt-BR",
    icons: [
      {
        src: "/icon",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
