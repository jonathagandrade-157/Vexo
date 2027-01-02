---
name: Only Seller
version: 2 (JON-265 fase 1; JON-266 J-1: neutros puros e paletas de destaque)
colors:
  dark:
    bg: "#000000"
    surface: "#0A0A0A"
    surface-raised: "#171717"
    field: "#050505"
    sidebar: "#0A0A0A"
    border: "#262626"
    fg: "#FAFAFA"
    fg-muted: "#A3A3A3"
    accent: "#DF2E22"
    accent-hover: "#C22A1D"
    on-accent: "#FFFFFF"
    accent-fg: "#FFC1C2"
    focus: "#FF9799"
    nav-active-bg: "#30181B"
    nav-active-fg: "#FFC1C2"
    success: { fg: "#8BE4AE", bg: "#15281E" }
    critical: { fg: "#FFAAA9", bg: "#381A1E" }
    neutral: { fg: "#E5E5E5", bg: "#1F1F1F" }
    warning: { fg: "#F5D06E", bg: "#2B220E" }
  light:
    bg: "#FFFFFF"
    surface: "#FFFFFF"
    surface-raised: "#FFFFFF"
    field: "#FFFFFF"
    sidebar: "#FFFFFF"
    border: "#E5E5E5"
    fg: "#0A0A0A"
    fg-muted: "#525252"
    accent: "#DF2E22"
    accent-hover: "#C22A1D"
    on-accent: "#FFFFFF"
    accent-fg: "#C22A1D"
    focus: "#C22A1D"
    nav-active-bg: "#FDECEA"
    nav-active-fg: "#B42318"
    success: { fg: "#14633A", bg: "#E3F5EA" }
    critical: { fg: "#9E1C14", bg: "#FBE5E4" }
    neutral: { fg: "#404040", bg: "#EEEEEE" }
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

Painel de trabalho, não vitrine de tecnologia. Branco e preto **puros** (cinza
sem matiz: R = G = B; a separação vem da borda, não de um fundo "papel"),
**uma única cor de destaque** (`accent`, o vermelho do Only Seller por padrão, que
cada pessoa troca por outra paleta) e tipografia firme. O produto precisa parecer ferramenta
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

Texto precisa de 4,5:1; borda de controle e ícone, de 3:1. Valores medidos por
`contrast()` (`features/theme/accent.ts`) e travados em `tests/unit/neutral-palette.test.ts`
e `tests/unit/accent-palettes.test.ts`.

| Par | Claro | Escuro |
|---|---|---|
| texto sobre fundo | 19,8:1 | 20,1:1 |
| texto sobre o contêiner mais alto (`#EEEEEE` / `#1F1F1F`) | 17,1:1 | 15,8:1 |
| texto apagado sobre fundo | 7,8:1 | 8,3:1 |
| texto apagado sobre o contêiner mais alto | 6,7:1 | 6,5:1 |
| borda de campo (`outline`) sobre fundo / painel | 4,7:1 / 4,7:1 | 6,1:1 / 5,7:1 |
| linha divisória (`line`) sobre fundo (decorativa, sem exigência) | 1,3:1 | 1,4:1 |
| branco sobre `#DF2E22` (botão vermelho) | 4,6:1 (tamanho 13 px/600 ou maior) | igual |
| `#C22A1D` sobre branco (texto de ação, claro) | 5,0:1 | — |
| `#FFC1C2` sobre `#000000` (texto de destaque, escuro) | 12,9:1 | — |

Se um texto sobre o vermelho não passar no tamanho usado, sobe o peso ou o
tamanho; **a cor não muda**.

## Paletas de destaque (JON-266, parte J-1)

Muda **só** a cor de destaque: botão principal (`bg-accent`), item ativo do menu
(`nav-active-*`), foco, links (`text-primary`) e gráficos. Fundo e texto seguem
branco e preto neutros, e o logo da Only Seller (etiqueta vermelha) não muda.

- **Prontas:** Vermelho Only Seller (padrão, valores fixos acima), Azul, Verde,
  Laranja, Grafite (preto no claro, branco no escuro) e Rosa. Geradas por
  `features/theme/accent.ts` e gravadas em `app/globals.css` por
  `npm run design:accents` (a trava `tests/unit/accent-palettes.test.ts` falha se o
  arquivo divergir do gerador).
- **Usar as cores da minha loja** (só no painel do lojista): deriva de
  `tenants.primary_color`. A cor é ajustada em luminosidade, sem mudar o matiz,
  até passar no contraste nos dois temas; quando precisa mudar, a tela avisa.
  Sem cor principal válida a opção fica desligada.
- **Contraste calculado, não suposto:** botão sobre fundo/painel 3:1, texto sobre o
  botão (e no hover) 4,5:1, texto de destaque 4,5:1 e foco 3:1 sobre TODAS as
  superfícies do tema (`#FFFFFF`, `#FAFAFA`, `#F5F5F5`, `#EEEEEE` no claro;
  `#000000`, `#0A0A0A`, `#171717`, `#262626` no escuro), item ativo 4,5:1.
  6.000 cores sorteadas mais amarelo, ciano, quase branco e quase preto passam.
- **Como vale:** cookie `os_accent_p_<id>` (painel) ou `os_accent_m_<id>` (master),
  com o id da pessoa no nome, lido no servidor: o primeiro quadro já sai na cor
  certa (testado sem JavaScript). Cópia no `localStorage` repõe o cookie se ele for
  apagado. O atributo `data-accent` fica no invólucro do painel/master e
  `:root:has(...)` leva as variáveis ao `<html>`, então diálogos e menus em portal
  também mudam. Trocar de paleta é só trocar variáveis CSS (sem folha nova nem JS
  no caminho crítico). A escolha do master e a do lojista são independentes.
- **Prévia ao vivo** em Configurações → Aparência do painel (lojista) e
  Configurações (master): escolher já recolore a tela, e só "Salvar cor" grava.
- **Paleta padrão da plataforma (MASTER):** em Configurações do master, "Aparência da plataforma" define a
  paleta de cada área (painel do lojista e master). Quem ainda não escolheu a própria herda; a escolha da pessoa
  sempre vence, e uma mudança do padrão não mexe em quem já escolheu. Guardada em `platform_settings` (só chaves
  `default_accent_painel` e `default_accent_master`; só o MASTER grava, por RLS; suporte vê em leitura; auditada em
  `audit_logs`). **A tabela é rascunho para a janela** (`supabase/migrations/20270102121000_platform_settings.sql`, fora de
  `supabase/migrations`): até lá o padrão é sempre o vermelho e o botão "Salvar padrão" avisa que depende da janela.
  O e2e aplica o rascunho no banco descartável só com `E2E_APPLY_SQL_DRAFTS=1` (`E2E_SQL_DRAFTS` do runner; só o `supabase-http`); na réplica de homologação a tabela não existe, e um e2e curto prova o estado real (aviso no master, tudo no vermelho).
- **Ainda não é do banco:** a escolha de cada pessoa vale por navegador (cookie). Guardá-la por conta e paleta por loja
  (`tenants.panel_accent`) é decisão de migration futura.

Contraste das paletas prontas (calculado):

| Paleta | Botão/fundo (claro, escuro) | Texto no botão | Texto de destaque (mín.) | Foco (mín.) | Item ativo |
|---|---|---|---|---|---|
| Vermelho | 4,6 / 4,6 | 4,6 | 5,0 claro, 9,8 escuro | 5,0 / 7,3 | 5,7 / 10,7 |
| Azul | 5,2 / 4,1 | 5,2 | 4,6 | 4,5 / 3,0 | 4,6 |
| Verde | 5,0 / 4,2 | 5,0 | 4,6 | 4,3 / 3,0 | 4,6 |
| Laranja | 5,2 / 4,1 | 5,2 | 4,5 | 4,5 / 3,1 | 4,6 |
| Grafite | 17,9 / 20,1 | 17,9 / 19,0 | 15,5 / 14,5 | 15,5 / 14,5 | 16,0 / 15,8 |
| Rosa | 4,6 / 4,6 | 4,6 | 4,5 | 4,0 / 3,3 | 4,5 / 4,6 |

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
