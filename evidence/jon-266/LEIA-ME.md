# JON-266 — evidências (fase 2 visual + movimento)

Código: branch `claude/jon-266-fase2-movimento` @ `b8c681c` (base: PR #34 `857d017` + parte C `22d3d39`).
Dados 100% sintéticos, Supabase local descartável. Nada de produção.

## Conteúdo
- `antes/` e `depois/`: telas por grupo em 360 e 1280 px (22 telas × 2 larguras). "Antes" = build do `22d3d39`; "depois" = build do código final. Mesmo spec nos dois.
  - `1-estoque-canais-financeiro-margem`, `2-pdv`, `3-clientes-compras-cupons`, `4-configuracoes-equipe-assinatura-fiscal-suporte`, `5-site-publico-e-acesso`, `6-vitrine`, `7-master`.
- `comparativos/`: lado a lado (antes à esquerda, depois à direita) do site público, do login e de 4 telas do painel.
- `movimento/sequencias/`: 8 folhas de quadros reais (4 interações × movimento normal e reduzido), CPU 4× mais lenta, celular 360 px.
- `movimento/videos/`: as mesmas 8 sequências em .webm (quadros do navegador montados com o tempo real de cada um).

## Medidas (CPU 4×, celular 360 px, pior interação de cada cenário)
| Interação | INP normal | INP reduzido | CLS |
|---|---|---|---|
| 1 adicionar ao carrinho (vitrine) | 80 ms | 48 ms | 0 |
| 2 gaveta de filtros (vitrine) | 144 ms | 88 ms | 0 |
| 3 salvar com Desfazer (catálogo) | 168–200 ms (mediana 184, 5 rodadas) | 152–176 ms (mediana 168) | 0 |
| 4 total do PDV | 128 ms | 96 ms | 0,002 / 0,004 |

Limites: INP < 200 ms, CLS < 0,05. A interação 3 passa, mas com margem curta no modo normal (clique de seleção do cartão do catálogo).

## Peso do JavaScript inicial (gzip, por rota, base × final)
- Painel (58 rotas): mediana +2,7 KB, máximo +3,5 KB. Teto da ordem: +25 KB.
- Loja (6 rotas): mediana +14,5 KB, máximo +25,0 KB (`/loja/[slug]/meus-pedidos`). Causa: ícones lucide em JS (parte A1), não as bibliotecas de movimento.
- Em troca, saiu a fonte Material Symbols: 4.011.996 bytes (`material-symbols-outlined.woff2`) em toda página com ícones.
- Sob demanda (não entram no JS inicial): NumberFlow 6,0 KB, sonner 9,4 KB, vaul 26,1 KB.
