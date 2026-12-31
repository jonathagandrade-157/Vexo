/**
 * JON-266 (parte B) — avisos com "Desfazer". O sonner é importado só na hora do aviso (o `ToasterLoader` do painel já o
 * trouxe depois da hidratação), então a tela de quem nunca recebe um aviso não paga por ele.
 *
 * Devolve uma função que tira o aviso da tela: a atualização otimista mostra o aviso no clique e, se o servidor recusar,
 * o aviso some (o texto de erro da tela fica no lugar dele).
 */
export async function notifyWithUndo(options: { message: string; undoLabel?: string; onUndo: () => void | Promise<void> }): Promise<() => void> {
  const { toast } = await import("sonner");
  const id = toast(options.message, {
    action: { label: options.undoLabel ?? "Desfazer", onClick: () => void options.onUndo() },
  });
  return () => {
    toast.dismiss(id);
  };
}
