/**
 * JON-222 ordem visual 2 — altura do hero dos modelos com imagem de fundo
 * (fashion, editorial, premium). Com banner, a imagem mantém presença: a
 * altura mínima de cada modelo e o respiro largo. Sem banner, o hero só
 * tem nome, descrição e botão, então fica compacto e a vitrine aparece na
 * primeira tela (360×800: foto e preço do primeiro produto inteiros;
 * 1280×720: a primeira fileira visível em pelo menos metade da altura).
 *
 * `bannerMinHeight` vem do modelo como classe literal (ex. "min-h-[460px]")
 * para o Tailwind encontrá-la no arquivo do modelo.
 */
export function storefrontHeroBoxClass(hasBanners: boolean, bannerMinHeight: string): string {
  return hasBanners ? `${bannerMinHeight} py-24` : "py-10 md:py-14";
}
