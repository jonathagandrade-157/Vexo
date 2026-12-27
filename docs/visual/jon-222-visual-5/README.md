# Visual 5, parte A: andamento do pedido do comprador

Capturas da página do pedido (`/loja/<loja>/pedido/<id>`, com a prova de
posse no link), geradas pelo teste `tests/e2e/order-timeline.spec.ts`
(perfil desktop, larguras 360 e 1280). Os dados são sintéticos, do
laboratório local. A vitrine segue o tema da loja, não o do aparelho, então
não há versão escura.

| Captura | O que mostra |
| --- | --- |
| `pedido-dois-volumes-360/1280` | WhatsApp confirmado pela loja, em preparação, volume 1 enviado com transportadora, rastreio e "Copiar código", volume 2 em separação, "1 de 2 volumes enviados" e entregue ainda por vir. O topo diz "Pedido recebido!" e "Pagamento confirmado pela loja." (não pede mais para enviar a mensagem). |
| `pedido-retirada-360/1280` | Retirada na loja: separando, pronto para retirada com o código de 6 dígitos para mostrar no balcão, e retirado por vir. |
| `pedido-cancelado-360/1280` | Cancelado antes do pagamento: recebido e cancelado, sem etapas futuras. O topo diz "Pedido cancelado" e não oferece o botão do WhatsApp. |

Antes desta parte, a página mostrava só o status do pagamento e, num pedido
pelo WhatsApp, sempre "Pedido criado com sucesso!" com o botão de enviar a
mensagem, mesmo depois de confirmado ou cancelado.
