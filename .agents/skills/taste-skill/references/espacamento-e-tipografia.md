# Espaçamento e tipografia

Trechos de `system.md` (upstream, MIT), traduzidos/adaptados ao painel; o que não existe no upstream está marcado.

- Escala de espaçamento 4, 8, 12, 16, 24, 32, 48, 64, 96 para todo `margin`, `gap` e `padding`. Nenhum número fora da escala. (Upstream: 4 a 128; o Only Seller usa até 96, conforme JON-266.)
- Deixe cada seção crescer com o conteúdo. Mantenha os cartões alinhados dentro de uma linha.
- Texto corrido com no máximo ~64 caracteres por linha (upstream `--measure: 64ch`; a JON-266 aceita 60–75).
- Destaque por contraste, nunca por cor: sem marca-texto e sem barras coloridas atrás de palavras.
- Um tamanho de tipo por papel. Painel: escala fechada 29/18/14/12 (JON-266, não vem do upstream). Texto legível e vivo em 390 px.
- Números tabulares em tabelas e valores (JON-266, não vem do upstream).
- Navegação: poucos substantivos simples, cada um em uma linha; o item atual leva `aria-current="page"`. Cada destino é um link direto.
- Alvos de toque de 44 px.
