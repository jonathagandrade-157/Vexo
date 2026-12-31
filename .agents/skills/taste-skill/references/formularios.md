# Formulários e acesso

Trechos de `system.md` (upstream, MIT).

- **Tamanho:** campos de 48 px com rótulo de 14 px e texto de 16 px (também no celular, para o navegador não ampliar a página); alvos de toque de 44 px; no máximo seis campos; uma coluna abaixo de 640 px.
- **Rótulos visíveis:** todo campo tem `<label for>` acima, em palavras que dizem o que entra. Placeholder nunca é o rótulo, e `aria-label` sozinho também não.
- **O campo certo:** `type="email"` com `autocomplete="email"`; `type="tel"` só para telefone que se precisa coletar; `inputmode="numeric"` para quantidade. A pessoa pode colar em qualquer campo, e o botão fica ativo até ser apertado.
- **Erros sob o campo:** verificados ao enviar, nunca enquanto digita. O campo com erro recebe `aria-invalid="true"` e o motivo logo abaixo, ligado por `aria-describedby`; o motivo diz o campo e o que escrever. O primeiro campo com erro recebe o foco e a linha de status diz quantos são.
- **Todo controle tem nome:** link, botão, campo, aba, chave; botão só com ícone leva `aria-label`.
- Títulos descem um nível por vez dentro de `main`. A ordem do tab é a ordem de leitura; nenhum `tabindex` acima de 0.
