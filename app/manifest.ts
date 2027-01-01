import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Only Seller — Loja online",
    short_name: "Only Seller",
    description: "Crie e gerencie sua loja online em um único painel.",
    start_url: "/",
    display: "standalone",
    background_color: "#000000",
    theme_color: "#000000",
    lang: "pt-BR",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "/marca/onlyseller-icone-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/marca/onlyseller-icone-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
