import Link from "next/link";

import { BrandMark } from "@/components/ui/brand-mark";
import { ThemeSwitcher } from "@/components/ui/theme-switcher";

const NAV_LINKS = [
  { href: "#funcoes", label: "Funções" },
  { href: "#planos", label: "Planos", needsPlans: true },
  { href: "#duvidas", label: "Dúvidas" },
];

/** Cabeçalho fixo e sólido do site público (JON-274): marca, três âncoras, Entrar e uma ação principal. */
export function MarketingHeader({ hasPlans = true }: { hasPlans?: boolean }) {
  return (
    <header className="sticky top-0 z-50 w-full border-b border-line bg-app text-fg">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-5 py-3 md:px-10">
        <Link aria-label="Only Seller, página inicial" className="inline-flex min-h-11 items-center" href="/">
          <BrandMark compact />
        </Link>
        <nav aria-label="Seções da página" className="hidden items-center gap-1 md:flex">
          {NAV_LINKS.filter((link) => hasPlans || !link.needsPlans).map((link) => (
            <a
              className="inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-semibold text-fg-muted transition-colors hover:bg-raised hover:text-fg"
              href={link.href}
              key={link.href}
            >
              {link.label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-1 sm:gap-2">
          <ThemeSwitcher touch />
          <Link
            className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold text-fg transition-[background-color,transform] duration-(--dur-state) hover:bg-raised active:scale-[0.97] sm:px-4"
            href="/login"
          >
            Entrar
          </Link>
          <Link
            className="inline-flex min-h-11 items-center rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent transition-[background-color,transform] duration-(--dur-state) hover:bg-accent-hover active:scale-[0.97] sm:px-5"
            href="/cadastro"
          >
            Começar
          </Link>
        </div>
      </div>
    </header>
  );
}
