import Link from "next/link";

import { Logo } from "@/components/brand/logo";
import { NotificationBell } from "@/components/painel/notification-bell";
import { SearchIconButton } from "@/components/painel/search-icon-button";
import { ThemeSwitcher } from "@/components/ui/theme-switcher";
import type { NotificationRow } from "@/features/notifications/schema";

/**
 * Header do painel — adaptado de `vexo_dashboard_principal_desktop`/
 * `_mobile`. Uma omissão de conteúdo deliberada em relação ao mockup
 * (mesmo padrão da Etapa 3: ajustar o que o mockup mostra para o que
 * existe de verdade, sem tocar tokens/estrutura): a barra de busca (não
 * há produtos/pedidos/clientes para buscar ainda). O sino de
 * notificações (D14.1) passa a existir de verdade — a lista/contador vêm
 * prontos do servidor (`app/painel/layout.tsx`), nunca inventados aqui.
 */
export function Header({
  userInitial,
  userName,
  notifications,
  unreadNotificationCount,
}: {
  userInitial: string;
  userName: string;
  notifications: NotificationRow[];
  unreadNotificationCount: number;
}) {
  return (
    <header className="fixed left-0 top-0 z-40 flex h-16 w-full items-center justify-between surface-glass border-b border-line px-margin-mobile md:left-64 md:w-[calc(100%-16rem)] md:px-margin-desktop">
      <Link aria-label="Only Seller, página inicial" className="md:hidden" href="/painel">
        <Logo height={22} />
      </Link>
      <div className="hidden flex-1 md:block" />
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
    </header>
  );
}
