export function BrandMark({ icon = "auto_awesome", compact = false }: { icon?: string; compact?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <span
        aria-hidden="true"
        className="material-symbols-outlined text-primary"
        style={{ fontVariationSettings: "'FILL' 1" }}
      >
        {icon}
      </span>
      <span className={`whitespace-nowrap font-display font-bold tracking-tight text-on-surface ${compact ? "text-lg sm:text-headline-sm" : "text-headline-sm"}`}>
        Only Seller
      </span>
    </div>
  );
}
