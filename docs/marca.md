# Marca da Only Seller

Aprovada pelo dono em 30/12/2026 (JON-268): **Monograma OS com etiqueta**, variação "pendurada", da família
Only (o anel do "O" é o mesmo do OnlyCard e a etiqueta usa o mesmo vermelho). Este documento diz como a marca é
construída, onde ela vive e o que nunca fazer com ela.

## Arquivos

| Arquivo | Para quê |
| --- | --- |
| `public/marca/onlyseller-logo.svg` | Logo completo que **segue o tema** (claro ou escuro, pela mídia `prefers-color-scheme` dentro do próprio SVG). |
| `public/marca/onlyseller-logo-fundo-claro.svg` | Logo completo com tinta `#1B1213`, para fundo claro. |
| `public/marca/onlyseller-logo-fundo-escuro.svg` | Logo completo com tinta `#FAF7F7`, para fundo escuro. |
| `public/marca/onlyseller-logo-sobre-vermelho.svg` | Tudo branco, para fundo `#DF2E22`. O furo da etiqueta é recorte, então mostra o vermelho. |
| `public/marca/onlyseller-monograma.svg` | Só o monograma, segue o tema. |
| `public/marca/onlyseller-monograma-pequeno.svg` | Monograma com respiro maior no recorte do "O", para até cerca de 24 px de altura. |
| `public/marca/onlyseller-icone-192.png`, `-512.png` | Ícones de instalação (PWA, "maskable"): fundo `#0B090A`, monograma dentro dos 80% centrais. |
| `app/icon.svg` | Ícone da aba: monograma pequeno, preto na aba clara e branco na escura. |
| `app/apple-icon.png` | 180 px, fundo `#0B090A`, monograma branco e etiqueta vermelha. |
| `app/favicon.ico` | 16, 32 e 48 px, versão pequena, em quadrado arredondado `#0B090A` (legível em qualquer aba). |
| `components/brand/logo.tsx` | Componente `Logo`. Os caminhos vêm de `components/brand/logo-geometry.ts` (**gerado**). |
| `components/ui/brand-mark.tsx` | `BrandMark`: o `Logo` nas telas de entrada, cabeçalhos e rodapés. |
| `scripts/marca/gerar_marca.py` | Gerador de tudo acima (SVG, PNG, ICO e `logo-geometry.ts`). |

Não edite os arquivos gerados à mão: mude o gerador e rode de novo.

```bash
python3 -m venv /tmp/marca-venv
/tmp/marca-venv/bin/pip install -r scripts/marca/requirements.txt
npm pack geist --pack-destination /tmp/geist && tar xzf /tmp/geist/geist-*.tgz -C /tmp/geist   # fonte (SIL OFL)
/tmp/marca-venv/bin/python scripts/marca/gerar_marca.py --fonte /tmp/geist/package/dist/fonts/geist-sans/Geist-Variable.ttf
# opcional: --previa /tmp/previa  (PNGs de 16, 24, 32, 48 e 180 px para conferir a olho)
```

## Construção

O monograma tem **100 unidades de altura** (171 de largura, contando a etiqueta); a origem é (0, 0).

- **O**: o anel do OnlyCard. Elipse externa de centro (48,67; 50), raios 46,85 e 51,16, girada 39,8°; elipse interna de
  centro (49,41; 50), raios 25,66 e 28,11, girada 34,5°.
  É **recortado pela borda do S ampliada por um respiro de 2,6 unidades** (4,2 na versão pequena) e o S passa por cima.
  O resultado é um caminho único, sem máscara; a borda recortada é achatada com tolerância de 0,02 unidade (menos de
  0,01 px a 28 px de altura). O recorte deixaria um fragmento do anel preso dentro do vazio do S; o gerador o descarta.
- **S**: o caminho aprovado, sem alteração (`S_PATH` no gerador).
- **Etiqueta**: vermelha, com o furo vazado (`fill-rule="evenodd"`), girada 35° em torno de (140, 11). A rotação é
  aplicada às coordenadas do arquivo final, e os arcos continuam arcos. O `viewBox` de cada arquivo é calculado para
  incluir a etiqueta inteira.
- **Nome**: "OnlySeller" em contornos da Geist (SIL OFL), peso 650, espaçamento -0,03 em, com o kerning da fonte. A
  maiúscula tem 61% da altura do monograma e o respiro entre o monograma e o nome é de 11,6% da altura. O nome fica
  centrado na vertical do monograma. A fonte só é lida pelo gerador: nada depende dela carregada.

## Cores

| Parte | Fundo claro | Fundo escuro | Sobre o vermelho |
| --- | --- | --- | --- |
| O, S e nome | `#1B1213` | `#FAF7F7` | `#FFFFFF` |
| Etiqueta | `#DF2E22` | `#DF2E22` | branca (o furo mostra o vermelho) |

No componente, a tinta é `var(--logo-ink, currentColor)` (segue a cor do texto, portanto o tema) e a etiqueta é
`var(--logo-accent, var(--accent, #DF2E22))`.

## Tamanhos e uso

- Altura padrão: **28 px**; **22 px** na barra lateral e no topo do painel; 24 px nos cabeçalhos compactos do site.
- **Abaixo de 400 px de largura de tela só o monograma** (`Logo variant="auto"` troca por CSS, sem JavaScript).
- Área de respiro: um quarto da altura do monograma (25 unidades, a altura da etiqueta) livre em volta.
- Tamanho mínimo: monograma de 16 px de altura, conferido nas prévias de 16, 24, 32 e 48 px (use a versão pequena
  até 24 px). Para o logo completo, 20 px de altura é a recomendação: nesse tamanho a maiúscula do nome tem 12 px.
- Acessibilidade: os SVGs do componente são decorativos (`aria-hidden`); o nome acessível fica no invólucro
  (`role="img"`, "Only Seller"). O **link do logo se chama "Only Seller, página inicial"**.

## O que nunca fazer

- `filter: invert()` para trocar de tema (use o arquivo ou o componente que já segue o tema).
- Pintar o O ou o S de vermelho: o vermelho é só da etiqueta.
- Degradê, sombra, brilho ou desfoque.
- Esticar, inclinar, girar ou recortar o conjunto; trocar a fonte do nome.
- Roxo em qualquer parte da marca.

O teste `tests/unit/brand-assets.test.tsx` trava os três últimos pontos nos SVGs (sem `filter`, degradê, máscara
nem cor fora da paleta, nenhuma na faixa do roxo) e confere que os arquivos gerados batem com o componente.

## Onde a marca aparece

Site (cabeçalho e rodapé), entrar, cadastro, recuperar e redefinir senha, confirmar e-mail, teste iniciado,
onboarding, páginas legais, "sem loja", acesso indisponível, painel (barra lateral e topo no celular), manifest
(`app/manifest.ts`), ícones e imagem de compartilhamento (`app/opengraph-image.tsx`, Open Graph).

## Pendências

- **E-mails**: o modelo ainda não usa a marca nova. Falta o PNG do logo servido pelo domínio (clientes de e-mail não
  carregam SVG) e a troca no modelo, que é da JON-235. O arquivo-base é `onlyseller-logo-fundo-claro.svg`, exportado
  em 2x a 400 px de largura.
- **Master** (`/master`): a barra interna ainda usa o texto "Only Seller MASTER"; não é área do cliente.
