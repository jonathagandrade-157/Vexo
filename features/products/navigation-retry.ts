/**
 * JON-272 parte C — nova tentativa de uma navegação client-side que o Next pode ter descartado.
 *
 * Depois de `router.push(destino)`, uma atualização do servidor ainda em curso (revalidate das ações de variação) pode
 * descartar a navegação. Por isso, passado um prazo, se a tela ainda é a mesma, tenta de novo com `replace`.
 *
 * "Ainda é a mesma tela" NÃO pode ser só "a URL é a mesma": quem publica, toca em Voltar e em Adicionar produto dentro do
 * prazo volta à MESMA URL, numa tela NOVA, e a tentativa do formulário anterior (já desmontado) a arrancava dali, para o
 * produto antigo. A tentativa precisa morrer com o formulário que a agendou: quem chama guarda o `cancel` devolvido e o
 * chama ao desmontar. Com isso, a tentativa só roda se o formulário que a agendou continua montado, que é exatamente o caso
 * em que a navegação foi descartada.
 */
export function scheduleNavigationRetry({
  target,
  formLocation,
  delayMs,
  readLocation,
  replace,
}: {
  target: string;
  formLocation: string;
  delayMs: number;
  readLocation: () => string;
  replace: (target: string) => void;
}): () => void {
  const timer = setTimeout(() => {
    // Nunca tira a pessoa de outra página: só repete se ainda estiver onde o formulário estava.
    if (readLocation() === formLocation) replace(target);
  }, delayMs);
  return () => clearTimeout(timer);
}
