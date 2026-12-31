---
name: Only Seller
version: 1 (JON-265, fase 1)
colors:
  dark:
    bg: "#0B090A"
    surface: "#151112"
    surface-raised: "#20191A"
    field: "#0F0C0D"
    sidebar: "#120E0F"
    border: "#392C2E"
    fg: "#FAF7F7"
    fg-muted: "#BFB2B3"
    accent: "#DF2E22"
    accent-hover: "#C22A1D"
    on-accent: "#FFFFFF"
    accent-fg: "#FFC1C2"
    focus: "#FF9799"
    nav-active-bg: "#30181B"
    nav-active-fg: "#FFC1C2"
    success: { fg: "#8BE4AE", bg: "#15281E" }
    critical: { fg: "#FFAAA9", bg: "#381A1E" }
    neutral: { fg: "#EED0D5", bg: "#2B1D20" }
    warning: { fg: "#F5D06E", bg: "#2B220E" }
  light:
    bg: "#F3F1EF"
    surface: "#FFFFFF"
    surface-raised: "#FFFFFF"
    field: "#FFFFFF"
    sidebar: "#FFFFFF"
    border: "#DED8D5"
    fg: "#1B1213"
    fg-muted: "#5D5557"
    accent: "#DF2E22"
    accent-hover: "#C22A1D"
    on-accent: "#FFFFFF"
    accent-fg: "#C22A1D"
    focus: "#C22A1D"
    nav-active-bg: "#FBE9E7"
    nav-active-fg: "#8F1D14"
    success: { fg: "#14633A", bg: "#E3F5EA" }
    critical: { fg: "#9E1C14", bg: "#FBE5E4" }
    neutral: { fg: "#4A4244", bg: "#ECE9E7" }
    warning: { fg: "#6B4A00", bg: "#FBF0D2" }
typography:
  family: Geist (interface inteira)
  mono: Geist Mono (só SKU, código e números de tabela)
  page-title: { size: 29px, weight: 730, tracking: -0.045em }
  module-title: { size: 18px, weight: 730 }
  text: { size: 14px, weight: 400 }
  label: { size: 12px, weight: 600 }
radii: { field: 8px, button: 9px, panel: 12px, dialog: 18px, pill: "só para status" }
icons: { library: lucide-react, stroke: 1.75, size: "16 a 20 px" }
motion:
  button-press: { scale: 0.975, duration: 140ms, easing: "cubic-bezier(.23, 1, .32, 1)" }
  dialog-in: { duration: 170ms }
  reduced-motion: instantâneo
---

# Only Seller — direção visual do painel

Documento de **design** (repositório público: sem credenciais, dados de clientes
nem estratégia comercial). A fonte dos valores em código é `app/globals.css`
(variáveis) e `tailwind.config.ts` (nomes). Este arquivo diz o porquê e as regras.

## Ideia

Painel de trabalho, não vitrine de tecnologia. Preto e branco quentes (um tom de
vinho na sombra, nunca cinza frio), **uma única cor de marca** (`accent`, o
vermelho do Only Seller) e tipografia firme. O produto precisa parecer ferramenta
de quem vende, não template.

## Tokens

Nomes semânticos (classes Tailwind): `bg-app`, `bg-panel`, `bg-raised`,
`bg-field`, `bg-sidebar`, `border-line`, `text-fg`, `text-fg-muted`, `bg-accent`
(`hover:bg-accent-hover`, `text-on-accent`), `text-accent-fg`, `outline-focus`,
`bg-nav-active-bg`/`text-nav-active-fg` e os pares de estado `success`,
`critical`, `neutral`, `warning` (cada um com `-bg`).

Os nomes antigos (Material 3 do Stitch: `primary`, `surface-container-*`,
`on-surface`, `outline`, `error`, `tone-*`) continuam como **apelidos** que
apontam para esta paleta. Tela nova não usa apelido; tela antiga migra aos poucos
(fase 2 e seguintes). Por isso nenhuma tela mostra mais o roxo, mesmo as que
ainda não foram migradas.

`text-primary` (cor de texto) aponta para `accent-fg`: rosa claro no escuro e
vermelho profundo no claro, para passar de 4,5:1. O vermelho puro da marca só
serve de **fundo** de botão e de marca.

### Contraste (WCAG, calculado)

| Par | Razão |
|---|---|
| branco sobre `#DF2E22` (botão) | 4,61:1 (tamanho 13 px/600 ou maior) |
| branco sobre `#C22A1D` (botão pressionado) | 5,76:1 |
| `#FFC1C2` sobre fundo `#0B090A` | 12,9:1 |
| texto apagado `#BFB2B3` sobre painel `#151112` | 9,1:1 |
| texto apagado `#5D5557` sobre `#F3F1EF` (claro) | 6,4:1 |
| borda de campo `#8F8183` sobre painel escuro | 5,0:1 |
| `#C22A1D` sobre branco (texto de ação, claro) | 5,8:1 |

Se um texto sobre o vermelho não passar no tamanho usado, sobe o peso ou o
tamanho; **a cor não muda**.

## Tipografia

- Geist em tudo; Geist Mono só em SKU, código e números de tabela.
- Título de página 29 px, peso 730, −0,045 em. Título de módulo 18 px, 730.
  Texto 14 px. Rótulo 12 px, 600.
- Sem rótulo em caixa alta, sem numeração decorativa, sem palavra colorida no
  título. (No painel o CSS também neutraliza `uppercase` e `tracking-wide*`.)

## Forma e profundidade

- Raios: campo 8, botão 9, painel 12, diálogo 18. Pílula só para status.
- Profundidade **só por superfície e borda**. Zero brilho, halo, gradiente ou
  sombra colorida.
- Vidro fosco (`.surface-glass`, `.surface-glass-raised`: `blur(14px)` sobre um
  fundo sólido) só em barras fixas, menus e diálogos. Com
  `prefers-reduced-transparency` ou sem `backdrop-filter`, fica o fundo sólido.

## Ícones

`components/ui/icon.tsx` (`<Icon name=… />`), lucide, traço 1,75, 16–20 px,
decorativos por padrão (`aria-hidden`). Passe `label` quando o ícone sozinho
carrega o sentido. Aceita os nomes antigos de Material Symbols (o pacote
`material-symbols` saiu em JON-266); um nome sem desenho lucide cai num círculo
vazio, e `tests/unit/icon-names-guard.test.ts` barra nome novo sem mapeamento.

## Estado e cor

Cor nunca vai sozinha: todo selo (`StatusBadge`) diz o estado em texto.
`critical` = erro que impede; `warning` ("atenção") = faltou algo, mas dá para
seguir (ex.: custo ausente no lucro da venda); `success`; `neutral`.
Vermelho de marca só na ação principal e na marca; estado crítico usa o próprio
par `critical`.

## Ação principal

Uma por tela, visível sem rolar no celular. As demais ações são `secondary` ou
`ghost`.

## Movimento

Durações e curvas existem **só** como tokens em `app/globals.css`: `--dur-exit`
120 ms, `--dur-press` 140, `--dur-state` 160, `--dur-dialog` 170, `--dur-enter`
200, `--dur-slow` 300; `--ease-out` `cubic-bezier(.23,1,.32,1)` e `--ease-in-out`.
No código: `duration-(--dur-state)`, `ease-(--ease-out)`. `transition-colors` e afins
já usam `--dur-state`.

- Toque e estado: 120–200 ms. Diálogo e gaveta: até 250 ms. Nada passa de 300 ms
  em ação frequente. Saída mais rápida que entrada (gaveta: 200 entra, 120 sai).
- Botão encolhe para 0,975 (`os-press`). Diálogo e menu nascem do ponto de origem
  (`os-dialog-in`). Ação repetida (código de barras no PDV, teclado) não anima.
- Toda animação é interrompível. Passar o mouse só vale com mouse
  (`@media (hover: hover)`, já garantido pelo Tailwind).
- Com `prefers-reduced-motion`, nenhuma transição anima: o estado muda na hora.
- Sem paralaxe, rolagem sequestrada, animação em laço, cursor próprio ou 3D.

`tests/unit/motion-guard.test.ts` barra `duration-150`, `ease-out`,
`cubic-bezier(...)`, `300ms` e `transition-all` fora dos tokens.

## Componentes base (fase 1)

Botão (`components/ui/button.tsx`: principal, secundário, discreto, perigo),
campos (`text-field`, `select-field`, `textarea-field`), selo de status
(`status-badge.tsx`), painel (`bg-panel` + `border-line` + `rounded-panel`),
diálogo (`components/painel/confirm-dialog.tsx`), tabela (cabeçalho 12 px/600,
números em Geist Mono), estado vazio (`panel-empty-state.tsx`).

## Telas-modelo migradas por inteiro

Início ("O que fazer agora"), Pedidos (lista e detalhe), Produtos (lista), e a
casca (barra lateral, barra superior, menu de baixo no celular).

## Trava automática

`tests/unit/design-guard.test.ts`: o que a direção visual aposentou está em
**zero** em `app/` e `components/`: `#7c3aed`, `violet-`, `purple-`, `blur-3xl`,
`bg-gradient`/`linear-gradient`, `glow`, `emerald-`/`amber-` (use `success` e
`warning`) e Material Symbols; também na casca, nos componentes base e nas
telas-modelo. Os tetos só descem. `tests/unit/motion-guard.test.ts` guarda o
movimento. `tests/e2e/design-axe.spec.ts` roda axe (WCAG 2 A/AA) nas telas-modelo
em claro e escuro, inclusive sobre o vidro fosco.

## Fase 2 (JON-266)

Telas de acesso (login, cadastro, recuperação) em coluna única de até 420 px,
sobre fundo liso, sem painel de marca, vidro, brilho ou linha de degradê. Véus
sobre foto na vitrine são cor chapada. Fora do escopo: logo e ícone do app
(JON-268), regras de negócio, rotas, permissões e banco.
