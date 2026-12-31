/**
 * JON-266 (parte B) — lê as durações e curvas de `app/globals.css` (tokens `--dur-*` e `--ease-*`) para as bibliotecas
 * que animam por JavaScript (NumberFlow). A fonte continua sendo o CSS: nada aqui repete milissegundo nem curva.
 */
export function cssDurationMs(token: string, fallbackMs: number): number {
  if (typeof document === "undefined") return fallbackMs;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallbackMs;
  return raw.endsWith("ms") ? value : raw.endsWith("s") ? value * 1000 : fallbackMs;
}

export function cssEasing(token: string): string {
  if (typeof document === "undefined") return "ease";
  return getComputedStyle(document.documentElement).getPropertyValue(token).trim() || "ease";
}

/** Tempo e curva de uma troca de número (entrada de estado: `--dur-enter` com `--ease-out`). */
export function numberTiming() {
  const timing = { duration: cssDurationMs("--dur-enter", 200), easing: cssEasing("--ease-out") };
  return { transformTiming: timing, spinTiming: timing, opacityTiming: { duration: cssDurationMs("--dur-state", 160), easing: "ease" } };
}
