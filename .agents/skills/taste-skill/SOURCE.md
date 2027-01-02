# Origem

- Repositório: `Leonxlnx/taste-skill`, skill `skills/taste-skill`, **v2.6.0**.
- Commit fixado: `033b4aa63209158a6a8dd90c8a20bc2e782efbca` (curto: 033b4aa), de 26/12/2026.
- Licença: MIT (arquivo `LICENSE` ao lado, copiado sem alteração).
- Instalado como **texto apenas**, por decisão do CEO. Os arquivos em `references/` são trechos do upstream escolhidos e adaptados à mão (traduzidos, encurtados); onde uma regra veio do Only Seller e não do upstream, o arquivo diz isso.

## O que veio do upstream

`system.md` (escala de espaçamento, tipo, cor, formulários, acesso, navegação), `cards.md` (dois níveis, sem vidro, acento uma vez), `icons.md` (um conjunto, uma espessura, uma cor), `motion.md` (hover em cor e preenchimento, imagens quietas), `writing.md` (texto que ajuda a agir).

## O que foi cortado e por quê

| Cortado | Por quê |
|---|---|
| `hooks:` (Stop → `gate.mjs`) e toda instrução de rodar `style.mjs`, `look.mjs`, `button.mjs`, `perf.mjs` etc. | roda código e abre navegador; o CEO pediu nenhum script, hook ou rede |
| `scripts/` (63 arquivos, 4,9 MB), `assets/` (112 MB), `library/`, `subskills/`, `tools/` | binários, imagens, JSON e código |
| `backgrounds.md`, `grounds.md`, `effects-*.md`, `scene*.md`, `three.md`, `moments.md`, `expressive.md`, `photos.md`, `drawing.md`, `craft.md`, `mockups.md`, `diagrams.md` | fundos animados, three.js, cenas, efeitos, assets e ilustração: contradizem a JON-266 |
| `compose.md`, `layout*.md`, `sections*.md`, `story.md`, `architecture.md`, `kit.md`, `gate.md`, `studio.md`, `picture-idea.md`, `copy*.md`, `tools.md`, `perf.md`, `frameworks.md` | páginas de marketing e o fluxo de scripts da skill; não se aplicam ao painel |
| trechos de `system.md`, `cards.md`, `motion.md`, `icons.md` sobre orbes, "grade da noite", logos de marcas, loops, cenas presas, `ui.pausable`, classes `.m-*`, `data-*` | dependem de scripts/assets da skill ou de efeitos proibidos (glow, degradê, aurora, roxo) |

## O que o upstream não cobre

Tabelas de dados e formulários de painel têm só o que está nos arquivos acima. A parte de tabelas em `cartoes-e-tabelas.md` e as regras de painel (escala 29/18/14/12, números tabulares, tokens de movimento) vêm do Only Seller e estão marcadas como tal.
