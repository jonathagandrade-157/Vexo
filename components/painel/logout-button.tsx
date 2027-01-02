import { Icon } from "@/components/ui/icon";
import { signOutAction } from "@/features/auth/sign-out-action";

/**
 * Um `<form action={serverAction}>` funciona direto num Server Component
 * — não precisa de `"use client"` nem de handler no browser para isto
 * (arquitetura §19: só Client Component onde existe interação real).
 */
export function LogoutButton({ variant }: { variant: "nav" | "settings" }) {
  if (variant === "settings") {
    return (
      <form action={signOutAction}>
        <button
          className="flex w-full items-center justify-center gap-2 os-press rounded-button border border-line px-4 py-2.5 font-label text-label-md text-fg transition-colors hover:bg-raised"
          type="submit"
        >
          <Icon name="logout" size={16} />
          Sair da conta
        </button>
      </form>
    );
  }

  return (
    <form action={signOutAction}>
      <button
        className="flex min-h-10 w-full items-center gap-3 rounded-field px-3 py-2 font-medium text-fg-muted transition-colors duration-(--dur-state) hover:bg-raised hover:text-fg"
        type="submit"
      >
        <Icon name="logout" size={18} />
        <span className="font-label text-label-md">Sair</span>
      </button>
    </form>
  );
}
