import { Logo } from "@/components/brand/logo";
import { MasterMobileNav } from "@/components/master/mobile-nav";

export function MasterHeader({ userInitial, userName, adminRole, isMaster = false }: { userInitial: string; userName: string; adminRole: string; isMaster?: boolean }) {
  return (
    <header className="fixed left-0 top-0 z-40 flex h-16 w-full items-center justify-between border-b border-outline-variant bg-surface/80 px-margin-mobile backdrop-blur-md md:left-[260px] md:w-[calc(100%-260px)] md:px-margin-desktop">
      <div className="flex items-center gap-1 md:hidden">
        <MasterMobileNav adminRole={adminRole} isMaster={isMaster} />
        <span className="flex items-center gap-2" data-testid="master-brand"><Logo height={22} variant="full" /><span className="rounded-full border border-line px-2 py-0.5 font-label text-label-sm font-semibold text-fg-muted">MASTER</span></span>
      </div>
      <div className="hidden flex-1 md:block" />
      <div
        className="flex h-8 w-8 items-center justify-center rounded-full border border-tertiary/40 bg-surface-container-high font-label text-label-md text-on-surface"
        title={userName}
      >
        {userInitial}
      </div>
    </header>
  );
}
