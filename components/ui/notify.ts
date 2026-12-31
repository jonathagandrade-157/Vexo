/**
 * JON-266 (parte B) — avisos com "Desfazer". O sonner é importado só na hora do aviso (o `ToasterLoader` do painel já o
 * trouxe depois da hidratação), então a tela de quem nunca recebe um aviso não paga por ele.
 */
export async function notifyWithUndo(options: { message: string; undoLabel?: string; onUndo: () => void | Promise<void> }) {
  const { toast } = await import("sonner");
  toast(options.message, {
    action: { label: options.undoLabel ?? "Desfazer", onClick: () => void options.onUndo() },
  });
}
