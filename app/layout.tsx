import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";

import { ThemeProvider } from "@/components/ui/theme-provider";
import { THEME_STORAGE_KEY } from "@/features/theme/theme";
import { getPublicEnv } from "@/lib/env";

import "material-symbols/outlined.css";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(getPublicEnv().NEXT_PUBLIC_SITE_URL),
  title: "Only Seller — Venda no site e no balcão com um estoque só",
  description: "Only Seller — loja online, balcão, estoque e lucro por venda no mesmo painel.",
  applicationName: "Only Seller",
  openGraph: {
    type: "website",
    locale: "pt_BR",
    siteName: "Only Seller",
  },
  twitter: {
    card: "summary_large_image",
  },
};

const themeBootstrapScript = `(() => {
  try {
    const stored = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
    const preference = stored === "light" || stored === "dark" || stored === "system" ? stored : "system";
    const resolved = preference === "system"
      ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : preference;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  } catch {}
})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="pt-BR"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrapScript }} />
      </head>
      <body className="bg-background font-body text-on-background antialiased">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
