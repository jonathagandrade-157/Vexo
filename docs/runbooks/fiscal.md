# Fiscal e exportações contábeis (JON-190)

Migration `20261222300000_fiscal.sql`.

> [!IMPORTANT]
> Hoje só existe o **emissor simulado**. Ele não fala com SEFAZ nem com
> emissor nenhum e **não tem valor fiscal**. A tela, o documento e o CSV
> exportado marcam o ambiente como "Simulado — sem valor fiscal".

## Três níveis

| Nível | Situação | O que falta |
| --- | --- | --- |
| Teste simulado | **Disponível e testado** (banco, unidade e navegador) | — |
| Homologação do emissor | **Bloqueada por constraint** (`fiscal_settings_homologation_gate`) | decisão fiscal confirmada; adaptador do emissor escolhido (nova migration ampliando `provider`); credencial do lojista no cofre |
| Decisão fiscal | **Pendente com o responsável fiscal** | UF do piloto, operação (CFOP/natureza), regime, emissor (SEFAZ direta ou intermediário), CSC da NFC-e, séries e prazos de cancelamento por UF |

Nenhuma configuração pelo painel tira a loja do simulado. Habilitar a
homologação exige código novo e autorização do dono.

## Permissões

| Permissão | Quem | O que libera |
| --- | --- | --- |
| `fiscal.view` | Dono, Admin, Gerente | ver documentos, exportar por competência |
| `fiscal.manage` | Dono, Admin | configurar, emitir, reconsultar, corrigir, cancelar, conceder acesso ao contador |

**Contador.** Concessão restrita com prazo (`fiscal_accountant_grants`, de 1 a
366 dias, revogável). A conta do contador precisa existir no VEXO.

- O contador entra em `/contador` e só exporta o CSV das lojas que concederam
  acesso.
- Não vira membro da equipe, não lê as tabelas (RLS) e não emite.
- Cada exportação fica na auditoria (`FISCAL_EXPORTED`, com `as: staff` ou
  `as: accountant`).

## Documento e origem

| Origem (referência) | Documento | Regra |
| --- | --- | --- |
| Venda no balcão (`PDV000123`) | NFC-e (modelo 65) | destinatário opcional |
| Pedido do site (`order_number`, só pago) | NF-e (55) | destinatário obrigatório |
| Devolução (`AT-000001`) | NF-e de devolução (55) | ligada à NFC-e **autorizada** da venda original (`related_document_id`) |

**Número.** O número é reservado **uma vez**, na preparação (contador por loja,
modelo, série e ambiente). A chave de acesso segue o leiaute de 44 dígitos; no
simulado o CNPJ fica zerado. Preparar de novo a mesma origem devolve o mesmo
documento. Uma origem tem no máximo um documento vivo por tipo.

**CPF/CNPJ.** Fica só no documento fiscal; o pedido do site continua sem CPF
(decisão D19.2.1). A tela e o CSV mostram o número mascarado (`*******4725`).
Guardar o número completo no documento é necessário para emitir; a retenção
depende da decisão fiscal e de LGPD.

## Ciclo

```
rascunho ─enviar─▶ enviado ─┬─ autorizado ─cancelar─▶ cancelado
   ▲                        ├─ rejeitado ─corrigir─▶ rascunho (mesmo número)
   │                        └─ sem resposta: continua "enviado"
   └──── reconsulta "não recebido" ◀── reconsultar
```

- **Rejeição e correção.** No simulado, a rejeição vem de:
  - CPF/CNPJ com dígito verificador errado → `SIM-207`;
  - NF-e sem destinatário → `SIM-225`.

  Para corrigir, troque o destinatário e envie de novo. O número continua o
  mesmo.
- **Resposta perdida.** O envio fica "Enviado, sem resposta" e **não pode ser
  reenviado** (`fiscal_begin_attempt` recusa).
  - O botão disponível é **Reconsultar**, que pergunta ao emissor pela chave.
  - Se o emissor autorizou, o documento é registrado como autorizado, sem
    segunda emissão.
  - Se o emissor não recebeu, o documento volta a rascunho e reenvia com o
    mesmo número.
  - Resposta atrasada de tentativa antiga é ignorada.
  - Se alguém reenviar a mesma chave, o emissor simulado responde duplicidade
    (`SIM-204`) com o protocolo original.
- **Simular perda de resposta.** Em Fiscal → Configuração, marque "Simular
  perda da resposta no próximo envio". O simulador autoriza e "perde" a
  resposta uma vez.
- **Cancelamento.** Só para documento autorizado, com justificativa de 15 a 255
  caracteres. O simulador aceita até 24 h depois da autorização; o prazo real
  depende da UF e do modelo (pendência da decisão fiscal). Depois de cancelado,
  a origem pode receber um documento novo, com número novo.

Tudo fica no histórico do documento (`fiscal_document_events`) e na auditoria
(`FISCAL_*`).

## Credenciais por lojista

`fiscal_settings.credential_ref` guarda **só o nome** da credencial no cofre
(ex.: `vault:fiscal/minha-loja/a1`).

- O formato aceito impede colar certificado, senha ou CSC: qualquer texto como
  `-----BEGIN ...` é recusado.
- Cada loja tem a sua linha, com RLS.
- Ler a credencial no cofre e assinar o XML fica com o adaptador real, ainda
  não implementado.

## Exportação por competência

- **Equipe:** Fiscal → Documentos → Competência → Exportar CSV
  (`/painel/fiscal/exportar?competencia=AAAA-MM`).
- **Contador:** `/contador/exportar?loja=<id>&competencia=AAAA-MM`.

O CSV traz:
- os documentos autorizados e cancelados emitidos no mês;
- chave, número, série, ambiente, protocolo, destinatário mascarado, valor,
  origem, chave referenciada (devolução) e data de cancelamento.

Células que começam com `=`, `+`, `-` ou `@` são neutralizadas contra fórmula
de planilha.

## Roteiro reproduzível (local)

1. Postgres de teste:

   ```bash
   RUN_INTEGRATION_TESTS=1 npx vitest run tests/integration/fiscal.test.ts
   ```

   Cobre rejeição e correção, resposta perdida e reconsulta, devolução,
   cancelamento, exportação, contador, isolamento e trava de homologação.
2. Unidade:

   ```bash
   npx vitest run tests/unit/fiscal-flow.test.ts
   ```

   Cobre o orquestrador com emissor falso que recebe de verdade e perde a
   resposta.
3. Navegador:

   ```bash
   node tests/e2e/run-pdv-local.mjs tests/e2e/merchant-fiscal.spec.ts
   ```

   Usa o Supabase local descartável, em 3 tamanhos de tela.

## Próximos passos (dependem do dono e do responsável fiscal)

1. Decidir UF, operação, regime, emissor e séries; registrar em Fiscal →
   Configuração, que serve de anotação.
2. Contratar o emissor ou credenciar na SEFAZ da UF (gasto e contrato: exigem
   autorização do dono).
3. Guardar o certificado A1 e o CSC no cofre do ambiente de homologação, nunca
   no Git, no Linear ou no chat.
4. Implementar o adaptador (`FiscalProvider` em `features/fiscal/fiscal-flow.ts`)
   e ampliar `provider` na migration. Rodar o mesmo roteiro contra a
   homologação do emissor.
