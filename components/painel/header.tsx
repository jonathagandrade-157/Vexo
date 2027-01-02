import Link from "next/link";

import { StoreMark } from "@/components/painel/store-brand";
import { NotificationBell } from "@/components/painel/notification-bell";
import { SearchIconButton } from "@/components/painel/search-icon-button";
import { ThemeSwitcher } from "@/components/ui/theme-switcher";
import type { NotificationRow } from "@/features/notifications/schema";
import type { MenuFormat } from "@/features/painel/menu-format";
import { storeHomeLabel, type StoreBrand } from "@/features/painel/store-brand-model";

/**
 * Header do painel — adaptado de `vexo_dashboard_principal_desktop`/
 * `_mobile`. Uma omissão de conteúdo deliberada em relação ao mockup
 * (mesmo padrão da Etapa 3: ajustar o que o mockup mostra para o que
 * existe de verdade, sem tocar tokens/estrutura): a barra de busca (não
 * há produtos/pedidos/clientes para buscar ainda). O sino de
 * notificações (D14.1) passa a existir de verdade — a lista/contador vêm
 * prontos do servidor (`app/painel/layout.tsx`), nunca inventados aqui.
 */
interface HeaderData {
  userInitial: string;
  userName: string;
  notifications: NotificationRow[];
  unreadNotificationCount: number;
}

/** Busca (celular), tema, sino e avatar: o mesmo bloco no cabeçalho dos formatos A e B, no celular e na barra do formato C. */
export function HeaderActions({ userInitial, userName, notifications, unreadNotificationCount }: HeaderData) {
  return (
    <div className="flex items-center gap-2">
      <SearchIconButton />
      <ThemeSwitcher />
      <NotificationBell initialNotifications={notifications} initialUnreadCount={unreadNotificationCount} />
      <div
        className="flex h-8 w-8 items-center justify-center rounded-full border border-line bg-raised font-label text-label-md text-fg"
        title={userName}
      >
        {userInitial}
      </div>
    </div>
  );
}

/** Deslocamento do cabeçalho no computador por formato (A: 256 px, B: trilho de 84 + submenu de 224, C: a barra do topo o substitui). */
const DESKTOP_INSET: Record<MenuFormat, string> = {
  a: "md:left-64 md:w-[calc(100%-16rem)]",
  b: "md:left-[19.25rem] md:w-[calc(100%-19.25rem)]",
  c: "md:hidden",
};

export function Header({ format = "a", brand, ...data }: HeaderData & { format?: MenuFormat; brand: StoreBrand }) {
  return (
    <header className={`fixed left-0 top-0 z-40 flex h-16 w-full items-center justify-between surface-glass border-b border-line px-margin-mobile md:px-margin-desktop ${DESKTOP_INSET[format]}`}>
      <Link aria-label={storeHomeLabel(brand.name)} className="flex min-w-0 items-center gap-2 md:hidden" href="/painel">
        <StoreMark brand={brand} size={32} />
        <span className="max-w-[9.5rem] truncate font-headline text-body-sm font-semibold text-fg">{brand.name}</span>
      </Link>
      <div className="hidden flex-1 md:block" />
      <HeaderActions {...data} />
    </header>
  );
}
