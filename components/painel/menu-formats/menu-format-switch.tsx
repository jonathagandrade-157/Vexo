"use client";

import dynamic from "next/dynamic";

import type { NotificationRow } from "@/features/notifications/schema";
import type { StoreBrand } from "@/features/painel/store-brand-model";

/**
 * Carrega o código do formato B ou C só quando ele é o escolhido. O servidor (layout) já renderiza o menu certo no
 * HTML; o `dynamic` daqui é o que mantém o JS do outro formato fora do pacote da tela (um import direto no layout
 * colocaria B e C na lista de scripts de TODA tela do painel, mesmo para quem usa o A).
 */
const MenuRail = dynamic(() => import("./menu-rail").then((mod) => mod.MenuRail));
const MenuTop = dynamic(() => import("./menu-top").then((mod) => mod.MenuTop));

export function MenuFormatSwitch(
  props:
    | { format: "b"; brand: StoreBrand; grantedPermissions: string[]; counters: Record<string, number> }
    | {
        format: "c";
        brand: StoreBrand;
        grantedPermissions: string[];
        userInitial: string;
        userName: string;
        notifications: NotificationRow[];
        unreadNotificationCount: number;
      },
) {
  if (props.format === "b") return <MenuRail counters={props.counters} grantedPermissions={props.grantedPermissions} brand={props.brand} />;
  return (
    <MenuTop
      brand={props.brand}
      grantedPermissions={props.grantedPermissions}
      notifications={props.notifications}
      unreadNotificationCount={props.unreadNotificationCount}
      userInitial={props.userInitial}
      userName={props.userName}
    />
  );
}
