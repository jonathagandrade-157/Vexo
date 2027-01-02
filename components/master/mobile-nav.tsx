"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import { MasterNavList } from "@/components/master/nav-list";
import { Logo } from "@/components/brand/logo";
import { LogoutButton } from "@/components/painel/logout-button";
import { Icon } from "@/components/ui/icon";

/**
 * JON-197 — menu do MASTER no celular. Antes não havia menu abaixo de
 * `md`. A gaveta desliza da esquerda com fundo escurecido (200 ms, só
 * transform/opacity); fecha por toque fora, botão Fechar, Escape ou
 * navegação, e devolve o foco ao botão que a abriu. Fechada, fica `inert`
 * e invisível (ao fechar, a visibilidade só muda ao fim do deslize; ao
 * abrir, muda na hora para o foco ir ao botão Fechar): não recebe foco,
 * toque nem leitor de tela e não bloqueia a página. Com movimento
 * reduzido, abre e fecha sem deslocamento.
 *
 * A gaveta é renderizada em `document.body` (portal): o cabeçalho usa
 * `backdrop-blur`, que vira o bloco de contenção de filhos `fixed` e
 * prenderia o fundo escurecido à altura do cabeçalho.
 */
const noopSubscribe = () => () => {};
export function MasterMobileNav({ adminRole, isMaster = false }: { adminRole: string; isMaster?: boolean }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const lastPath = useRef(pathname);
  // Só no cliente existe `document.body` para o portal; no servidor a gaveta (fechada) não é renderizada.
  const isClient = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  // Navegou (inclusive pelo voltar do navegador): fecha sem roubar o foco da nova página.
  useEffect(() => {
    if (lastPath.current !== pathname) {
      lastPath.current = pathname;
      setOpen(false);
    }
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    panelRef.current
      ?.querySelector<HTMLElement>("[data-drawer-close]")
      ?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
        return;
      }
      // Mantém o Tab dentro da gaveta enquanto ela está aberta.
      if (event.key === "Tab" && panelRef.current) {
        const focusable = panelRef.current.querySelectorAll<HTMLElement>(
          "a[href], button:not([disabled])",
        );
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, close]);

  return (
    <>
      <button
        aria-controls="master-mobile-drawer"
        aria-expanded={open}
        aria-label="Abrir menu"
        className="-ml-2 flex h-11 w-11 items-center justify-center rounded-lg text-on-surface transition-colors hover:bg-surface-container-high md:hidden"
        data-testid="master-menu-open"
        onClick={() => setOpen(true)}
        ref={buttonRef}
        type="button"
      >
        <Icon name="menu" size={24} />
      </button>

      {isClient
        ? createPortal(
            <div
              className={`fixed inset-0 z-50 md:hidden ${open ? "visible" : "pointer-events-none invisible transition-[visibility] duration-(--dur-exit) motion-reduce:transition-none"}`}
              inert={!open}
            >
              <div
                aria-hidden="true"
                className={`absolute inset-0 bg-black/60 transition-opacity ${open ? "duration-(--dur-enter)" : "duration-(--dur-exit)"} ease-(--ease-out) motion-reduce:transition-none ${open ? "opacity-100" : "opacity-0"}`}
                data-testid="master-menu-backdrop"
                onClick={() => close(true)}
              />
              <div
                aria-label="Menu MASTER"
                aria-modal="true"
                className={`absolute inset-y-0 left-0 flex w-[min(300px,85vw)] flex-col border-r border-outline-variant bg-surface-container-lowest py-unit shadow-xl transition-transform ${open ? "duration-(--dur-enter)" : "duration-(--dur-exit)"} ease-(--ease-out) motion-reduce:transition-none ${
                  open ? "translate-x-0" : "-translate-x-full"
                }`}
                data-testid="master-menu-drawer"
                id="master-mobile-drawer"
                ref={panelRef}
                role="dialog"
              >
                <div className="mb-6 mt-2 flex items-center justify-between gap-3 px-gutter">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2">
                      <Logo height={22} variant="full" />
                      <span className="rounded-full border border-line px-2 py-0.5 font-label text-label-sm font-semibold text-fg-muted">MASTER</span>
                    </p>
                    <p className="truncate font-label text-label-sm text-on-surface-variant">
                      {adminRole}
                    </p>
                  </div>
                  <button
                    aria-label="Fechar menu"
                    className="flex h-11 w-11 items-center justify-center rounded-lg text-on-surface-variant transition-colors hover:bg-surface-container-high hover:text-on-surface"
                    data-drawer-close
                    data-testid="master-menu-close"
                    onClick={() => close(true)}
                    type="button"
                  >
                    <Icon name="close" size={24} />
                  </button>
                </div>
                <nav
                  aria-label="Menu MASTER"
                  className="flex-1 overflow-y-auto px-unit"
                >
                  <MasterNavList isMaster={isMaster} onNavigate={() => close(false)} />
                </nav>
                <div className="mt-auto space-y-2 px-unit pt-4">
                  <Link
                    className="flex items-center gap-3 rounded-lg px-3 py-2 font-medium text-on-surface-variant transition-colors duration-(--dur-enter) hover:bg-surface-container-high hover:text-on-surface"
                    href="/painel"
                    onClick={() => close(false)}
                  >
                    <Icon name="arrow_back" size={24} />
                    <span className="font-label text-label-md">
                      Voltar ao painel
                    </span>
                  </Link>
                  <LogoutButton variant="nav" />
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
