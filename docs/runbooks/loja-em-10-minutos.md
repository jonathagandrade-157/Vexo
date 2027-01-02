# Loja em 10 minutos: o cronômetro (JON-260)

A aposta: pelo celular, quem se cadastra chega à loja publicada, com 1 produto
vendável (preço, foto, estoque 1) visível na vitrine pública, em até 10 minutos e
sem ajuda. Este runbook diz **como medir**, **o que a medida mostrou** e **o que
foi mudado**. O teste que mede é `tests/e2e/store-in-10-minutes.spec.ts`.

## Como medir

```bash
npm run test:e2e:supabase -- --trace off --reporter=list --project=mobile-360 store-in-10
```

O teste cria uma conta sintética no Supabase local, passa por todas as regras
reais (aceite dos termos, senha, **confirmação de e-mail pelo link**, CPF/CNPJ
sintético, publicação) a 360 px e termina na vitrine pública. A tabela sai no log
(`JON260_TABLE_START`) e como anexo `cronometro.md`.

Por etapa, o teste mede:

| Coluna | O que é |
|---|---|
| Máquina (s) | Tempo do navegador automatizado. **Não é o tempo de uma pessoa.** |
| Telas | Telas distintas vistas (título principal). O e-mail conta como uma tela. |
| Campos obrigatórios | Campos que o teste precisou preencher. Se a tela exigir mais um, o teste falha antes do fim. |
| Campos exibidos | Controles de formulário visíveis na tela, obrigatórios ou não. |
| Toques | Toques em botões e links. |
| Profundidade | Até onde se rola para alcançar o último campo obrigatório, em telas de 800 px. |

### Tempo humano: a conta

- **Conta da ordem:** 3 s por campo simples; 10 s por foto ou escolha. Só campos
  obrigatórios (não conta ler, decidir o nome nem digitar mais devagar).
- **Conta ampliada (suposição nossa, não medida):** a conta da ordem + 2 s por
  toque + 4 s por tela lida + 45 s, uma vez, para ir ao e-mail e voltar.

As constantes estão no topo do teste (`HUMAN`). Nenhuma delas foi medida com
gente; servem para **comparar antes e depois**, não para prometer um tempo.

## Linha de base (antes de JON-260)

Base `4cc27e8`+ (cabeça da PR #34), 360 px, base sintética local.

| Etapa | Máquina (s) | Telas | Campos obrig. | Campos exibidos | Toques | Fotos | Profund. | Humano ordem (s) | Humano ampliado (s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1. Conta (e-mail, senha, aceite) | 1,3 | 1 | 3 | 3 | 1 | 0 | 0,7 | 9 | 15 |
| 2. Confirmar o e-mail | 0,7 | 1 | 0 | 0 | 0 | 0 | | 0 | 49 |
| 3. Dados da loja | 1,7 | 1 | 4 | 4 | 1 | 0 | 0,8 | 12 | 18 |
| 4. Teste grátis iniciado | 0,8 | 1 | 0 | 0 | 1 | 0 | | 0 | 6 |
| 5. Onboarding: Loja online | 0,3 | 1 | 0 | 1 | 1 | 0 | | 0 | 6 |
| 6. Onboarding: Seu negócio (pular) | 1,1 | 1 | 0 | 6 | 1 | 0 | | 0 | 6 |
| 7. Onboarding: Revisar loja (pular) | 0,4 | 1 | 0 | 6 | 1 | 0 | | 0 | 6 |
| 8. Onboarding: Publicar | 1,3 | 1 | 0 | 0 | 1 | 0 | | 0 | 6 |
| 9. Painel (abrir o primeiro produto) | 0,5 | 1 | 0 | 0 | 1 | 0 | | 0 | 6 |
| 10. Produto (nome, preço, estoque, foto) | 1,9 | 1 | 3 | 13 | 1 | 1 | 2,1 | 19 | 25 |
| **Total** | 9,8 | **10** | **10** | 33 | **9** | 1 | | **40** | **143** |

Leitura honesta: a conta ampliada dá cerca de 2,4 minutos de interação. Pelos
números, o orçamento de 10 minutos **não** está ameaçado pela quantidade de campos
ou de telas; o que pode estourá-lo é o que o teste não mede: decidir o nome e o
preço, tirar a foto, achar o e-mail, dúvida diante de uma tela. Medir isso pede
gente de verdade (um piloto), e isto não substitui um piloto.

### As 3 maiores fontes de atrito

1. **Telas de passagem no onboarding (36 s de 143 na conta ampliada).** Entre o
   cadastro e o produto há 6 telas sem nenhum campo obrigatório: teste iniciado,
   "Loja online", "Seu negócio" (6 campos, todos opcionais), "Revisar loja",
   "Publicar" e o painel. A mais vazia era "Loja online": hoje o produto só oferece
   e-commerce, a tela pedia para confirmar a única opção, já marcada.
2. **Formulário de produto longo no celular.** Para vender só se precisa de nome,
   preço, estoque e foto, mas a tela mostra 13 campos e a pessoa rola 2,1 telas de
   800 px para chegar ao último campo obrigatório (nome no topo, foto no meio, preço
   e estoque depois de SKU, código de barras, peso e dimensões vêm mais abaixo).
3. **Ida ao e-mail (49 s de 143).** É a maior parcela, mas é regra de segurança
   (confirmação de identidade) e o modelo do e-mail é tema da JON-235. **Não foi
   tocado** e não deve ser, nesta ordem.

## O que foi mudado (só o primeiro atrito, sem migration)

"Configurar minha loja" (tela do teste grátis) deixou de ser um link para a tela de
escolha única e passou a ser um botão que, num só passo no servidor, grava o tipo da
loja (e-commerce, a única opção) e fecha a etapa "Loja online". A pessoa cai direto
em "Seu negócio".

- `features/onboarding/actions.ts`: `startOnboardingAction`, com a mesma gravação de
  `saveBusinessTypeAction` (extraída para `persistBusinessType`, um só caminho).
  Tenant resolvido só pela sessão (dono com onboarding pendente), gravação pela sessão
  sob a RLS, nunca sobrescreve um tipo já definido, e só age quando há exatamente uma
  opção. Qualquer falha cai na tela de sempre, `/onboarding/segmento`, que continua
  existindo para quem chega direto.
- `app/(auth)/trial/sucesso/`: o botão mostra "Abrindo…" na hora e bloqueia toque
  duplo.
- Não mudou: e-mail, senha, aceite, documento, confirmação do e-mail, RLS, o modelo do
  e-mail de confirmação. Nenhuma migration.

### Depois

| Etapa | Máquina (s) | Telas | Campos obrig. | Campos exibidos | Toques | Fotos | Profund. | Humano ordem (s) | Humano ampliado (s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1. Conta (e-mail, senha, aceite) | 1,3 | 1 | 3 | 3 | 1 | 0 | 0,7 | 9 | 15 |
| 2. Confirmar o e-mail | 0,6 | 1 | 0 | 0 | 0 | 0 | | 0 | 49 |
| 3. Dados da loja | 1,7 | 1 | 4 | 4 | 1 | 0 | 0,8 | 12 | 18 |
| 4. Teste grátis → configurar a loja | 1,4 | 1 | 0 | 0 | 1 | 0 | | 0 | 6 |
| 5. Onboarding: Seu negócio (pular) | 0,3 | 1 | 0 | 6 | 1 | 0 | | 0 | 6 |
| 6. Onboarding: Revisar loja (pular) | 0,4 | 1 | 0 | 6 | 1 | 0 | | 0 | 6 |
| 7. Onboarding: Publicar | 1,3 | 1 | 0 | 0 | 1 | 0 | | 0 | 6 |
| 8. Painel (abrir o primeiro produto) | 0,5 | 1 | 0 | 0 | 1 | 0 | | 0 | 6 |
| 9. Produto (nome, preço, estoque, foto) | 1,9 | 1 | 3 | 13 | 1 | 1 | 2,1 | 19 | 25 |
| **Total** | 9,2 | **9** | **10** | 32 | **8** | 1 | | **40** | **137** |

Ganho: −1 tela, −1 toque, −6 s na conta ampliada (143 → 137), −1 s de máquina. É
um ganho pequeno (≈4 %): foi a fatia mais barata e mais segura do atrito 1, e ela
**não** resolve sozinha as telas de passagem que restam (Seu negócio, Revisar,
Publicar, painel). O atrito 2 (formulário de produto) é a próxima candidata.

## Atrito 2 corrigido: primeiro produto em uma tela (JON-272)

Na criação, a tela mostra só **nome, preço, estoque (já com 1) e foto**, e "Publicar
produto" logo abaixo, tudo na primeira tela de 800 px. O resto (descrição, categoria,
preço promocional, SKU, código de barras, aviso de estoque, peso e medidas, opções e
variações) fica em **"Mais detalhes"**, recolhido, e continua sendo enviado e validado
pelo servidor como antes. Se o servidor recusar um campo que está lá dentro (código de
barras repetido, por exemplo), a seção abre sozinha e mostra o motivo. A edição de um
produto existente não mudou: tudo aberto.

- Não mudou: validação do servidor, preço, estoque, RLS, nenhuma migration. O 1 de
  estoque é só o valor inicial do campo; vale para produto simples. Com opções e
  variações o campo do produto começa vazio (o saldo é de cada variação), como sempre foi.
- O botão da criação passou de "Salvar produto" para "Publicar produto" (o produto
  nasce ativo, como antes). Na edição segue "Salvar alterações".

| Etapa 9 (Produto) | Antes | Depois |
|---|---:|---:|
| Campos exibidos | 13 | **3** |
| Campos obrigatórios preenchidos pela pessoa | 3 (nome, preço, estoque) | **2** (nome, preço; o estoque já vem com 1) |
| Profundidade (telas de 800 px, até o último obrigatório e o botão) | 2,1 | **0,87** (nada para rolar) |
| Humano, conta da ordem (s) | 19 | **16** |
| Humano ampliado (s) | 25 | **22** |

Total da jornada: campos obrigatórios 10 → **9**, conta da ordem 40 → **37 s**, ampliada
137 → **134 s**; telas e toques iguais (9 e 8).

## Atrito 1 restante corrigido: onboarding sem telas de passagem (JON-275)

Do teste grátis ao produto criado eram 9 telas, 5 delas sem nenhum campo obrigatório ("Loja online" já
saiu na JON-260; sobravam "Seu negócio", "Revisar loja", "Publicar" e o painel vazio). Agora:

- **"Revisar loja" e "Publicar" viraram uma tela só**: "Publicar sua loja", com o botão "Publicar minha loja" acima da
  prévia real da loja (a 360×800 a prévia ocupa a tela toda).
- **"Seu negócio" saiu do caminho.** Os campos (todos opcionais) continuam em Configurações → Minha loja, e o checklist
  do painel ("Complete as informações da loja") sugere completá-los depois.
- **Ao publicar, vai direto ao cadastro do primeiro produto** (JON-272), não ao painel vazio. Quem já tem produto vai ao painel.
- Garantias mantidas: progresso gravado (`markOnboardingStepProgress`/`recomputeOnboardingCompletion`), tenant só da sessão,
  quem já passou do onboarding não volta, e `/onboarding/seu-negocio`, `/onboarding/revisar` e `/onboarding/segmento` (com o
  tipo já gravado) redirecionam para a etapa pendente, sem 404. Linhas antigas de `onboarding_progress` ("seu-negocio",
  "revisar") ficam no banco e são ignoradas. Sem migration.

### Depois (JON-275)

| Etapa | Máquina (s) | Telas | Campos obrig. | Campos exibidos | Toques | Fotos | Profund. | Humano ordem (s) | Humano ampliado (s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1. Conta (e-mail, senha, aceite) | 0,5 | 1 | 3 | 3 | 1 | 0 | 0,7 | 9 | 15 |
| 2. Confirmar o e-mail | 0,5 | 1 | 0 | 0 | 0 | 0 | | 0 | 49 |
| 3. Dados da loja | 1,1 | 1 | 4 | 4 | 1 | 0 | 0,8 | 12 | 18 |
| 4. Teste grátis → configurar a loja | 0,9 | 1 | 0 | 0 | 1 | 0 | | 0 | 6 |
| 5. Onboarding: Publicar sua loja | 0,9 | 1 | 0 | 0 | 1 | 0 | | 0 | 6 |
| 6. Produto (nome, preço, estoque, foto) | 1,6 | 1 | 2 | 3 | 1 | 1 | 0,87 | 16 | 22 |
| **Total** | 5,5 | **6** | **9** | 10 | **5** | 1 | | **37** | **116** |

| Total da jornada | Antes (JON-272) | Depois |
|---|---:|---:|
| Telas | 9 | **6** |
| Toques | 8 | **5** |
| Humano, conta da ordem (s) | 37 | 37 (os campos obrigatórios são os mesmos) |
| Humano ampliado (s) | 134 | **116** |

## Do 2º produto em diante (JON-272 parte B)

Depois do primeiro produto, o que pesa é repetir: Publicar → Voltar → Adicionar produto. O botão
secundário **Salvar e cadastrar outro** salva, reabre o formulário vazio (estoque 1), mantém a
categoria escolhida e mostra "Produto salvo: <nome>" com o link para ele.

Medido em `tests/e2e/merchant-product-save-another.spec.ts` (3 produtos seguidos, mesmo teste, contando
cada clique em botão ou link; digitar não conta):

| Caminho | Toques para 3 produtos |
| --- | --- |
| Antes (Publicar produto → Voltar → Adicionar produto) | **8** |
| Agora (Salvar e cadastrar outro) | **3** (+1 uma vez, para abrir "Mais detalhes" e escolher a categoria) |

**Duplicar produto** (lista e tela do produto) cria "<nome> (cópia)" inativo, com descrição,
categoria, preço, custo, peso e medidas, opções e variações. Não leva estoque (0), SKU, código
de barras, vínculos com anúncios, números de série nem fotos (apagar a foto de um produto remove
o arquivo do Storage, então dois produtos não podem apontar para o mesmo arquivo; a tela avisa).

## O orçamento

`BUDGET`, no topo do teste, é o teto da linha de base **depois**: **6 telas** (eram 9; meta da
JON-275: 6 ou menos até o produto criado), 9 campos obrigatórios, **5 toques** (eram 8), 37 s
(conta da ordem), **116 s** (ampliada; era 134), **profundidade do
produto 1** (o último campo obrigatório e o botão "Publicar produto" cabem na primeira
tela, nada para rolar; era 2,25) e **5 campos exibidos** na criação com "Mais detalhes"
recolhido (eram 13; medidos 3). O teste falha, listando todos os tetos furados de uma vez,
se qualquer um subir. Quando uma etapa melhorar, o orçamento **desce na mesma mudança**;
nunca sobe para "fazer passar".

Provado por mutação: com os tetos baixados (campos 8, 36 s, profundidade 0,5, exibidos 2),
o teste falha em cada um.

## Limites desta medida

- Base sintética local, sem rede real, sem e-mail real (o e-mail é lido do Mailpit
  local) e sem cartão.
- O tempo humano é estimativa por conta fixa, não observação de pessoas.
- Mede o caminho mínimo: pula "Seu negócio" e "Revisar loja". Quem preenche tudo gasta mais.
- Não mede 3G/4G, nem a primeira carga fria.
