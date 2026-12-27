# Visual 5, parte A: andamento do pedido do comprador

Capturas da página do pedido (`/loja/<loja>/pedido/<id>`, com a prova de
posse no link), geradas pelo teste `tests/e2e/order-timeline.spec.ts`
(perfil desktop, larguras 360 e 1280). Os dados são sintéticos, do
laboratório local. A vitrine segue o tema da loja, não o do aparelho, então
não há versão escura.

| Captura | O que mostra |
| --- | --- |
| `pedido-aguardando-pix-360/1280` | Pedido pelo WhatsApp aguardando pagamento: o bloco do Pix (QR, chave e copia e cola), o botão de enviar o comprovante e a linha do tempo com "recebido" cumprido e as próximas etapas por vir. |
| `pedido-pago-em-separacao-360/1280` | Pago e em separação, com a data de cada etapa já cumprida. |
| `pedido-enviado-360/1280` | Um volume enviado, com transportadora e código de rastreio. |
| `pedido-entregue-360/1280` | Entregue: o topo diz "Pedido entregue" e a linha do tempo fecha. |
| `pedido-pago-apos-cancelamento-360/1280` | Pagamento que chegou depois do cancelamento: o topo diz "Pedido cancelado" e pede para falar com a loja e combinar a devolução; a linha do tempo mostra recebido, cancelado e o pagamento recebido depois. |
| `pedido-dois-volumes-360/1280` | WhatsApp confirmado pela loja, em preparação, volume 1 enviado com transportadora, rastreio e "Copiar código", volume 2 em separação, "1 de 2 volumes enviados" e entregue ainda por vir. O topo diz "Pedido recebido!" e "Pagamento confirmado pela loja." (não pede mais para enviar a mensagem). |
| `pedido-retirada-360/1280` | Retirada na loja: separando, pronto para retirada com o código de 6 dígitos para mostrar no balcão, e retirado por vir. |
| `pedido-cancelado-360/1280` | Cancelado antes do pagamento: recebido e cancelado, sem etapas futuras. O topo diz "Pedido cancelado" e não oferece o botão do WhatsApp. |

Antes desta parte, a página mostrava só o status do pagamento e, num pedido
pelo WhatsApp, sempre "Pedido criado com sucesso!" com o botão de enviar a
mensagem, mesmo depois de confirmado ou cancelado.

# Visual 5, parte F: início do painel ("Para fazer agora")

Capturas de `/painel` com o mesmo banco local antes e depois, larguras 360 e
1280, tema claro e escuro (o painel segue o aparelho). "Antes" é a candidata
`efff0a2`; "depois" é esta branch, gerada por `tests/e2e/panel-tasks.spec.ts`
(perfil desktop) com dados sintéticos: um pagamento pelo WhatsApp a
confirmar, um pedido pago a preparar, um pacote pronto para despachar, uma
retirada esperando o cliente e um produto ativo sem estoque.

| Captura | O que mostra |
| --- | --- |
| `antes-painel-{360,1280}-{claro,escuro}` | Quatro cartões de indicador e botões "em breve" que não levavam a lugar algum; nada dizia o que fazer agora. |
| `depois-painel-{360,1280}-{claro,escuro}` | "Para fazer agora" no topo, só com o que tem mais de zero, cada linha com o total e o link para a lista já filtrada (o número é o total que a lista mostra). Depois as vendas e os primeiros passos. A 360 px a primeira tarefa aparece sem rolar. |

Regras conferidas pelos testes: o número de cada tarefa é o total da lista
que ela abre; pedido de outra loja não entra; função sem acesso a produtos não
vê a tarefa de estoque e função sem acesso a pedidos não vê o bloco; uma
leitura que falha aparece como "não deu para carregar", nunca como zero;
loja sem pedidos mostra os primeiros passos e nenhum bloco; tudo em dia vira
uma linha curta. O aviso da loja (pendente ou suspensa) só aparece quando
pede ação.

## Revisão da parte F

As capturas `depois-painel-*` foram geradas de novo com estes ajustes:

- "Pedidos pagos para preparar" conta só pedido `PAID` com pagamento
  `APPROVED`, e o link abre a lista com o mesmo filtro
  (`/painel/pedidos?alerta=preparar`), com o aviso do que está sendo mostrado.
  Pedido pago e depois reembolsado (segue `PAID`, pagamento `REFUNDED`) não
  entra no número nem na lista.
- "Comece a vender" só aparece em loja sem pedidos. Se a loja já tem
  produto, o texto e o botão levam à loja ("Ver minha loja"), não a
  "Adicionar meu primeiro produto".
- Lista de pedidos que não carregou mostra "Não deu para carregar os pedidos
  agora", como a expedição, nunca "Nenhum pedido encontrado".
- "Para fazer agora" com peso de título.
- Card de vendas: a loja online sempre; PDV e marketplaces só quando estão
  ligados ou venderam no período. O total segue somando todos.
- Checklist de quem já vendeu: "Faltam alguns ajustes para deixar sua loja
  completa." em vez de "para começar a vender".
- Menu lateral: o botão "Vexo AI Spark" abria só uma página "em breve" e
  escondia os últimos itens a 1280 px. Saiu do menu, com a página. A lista
  rola dentro do menu, e o teste confere a 1280 x 720 que cada item é
  alcançado pelo Tab e fica visível com o foco.

Parte A (acompanhamento do pedido), sem nova rodada: o topo do pedido à
espera da loja tem uma frase só, com o próximo passo ("Envie o pedido e o
comprovante do Pix pelo WhatsApp para a loja confirmar."); "Pix" em vez de
"PIX" nos textos da loja; o preço de cada item do resumo tem o mesmo tamanho
das outras linhas.
