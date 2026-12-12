# Backup e recuperação do VEXO

Atualização: 2026-11-05. **P0 aberto.** Implementação preparada e laboratório
sintético aprovado; nenhuma cópia de produção foi exportada. A escolha
de B2 registra o provedor; não autoriza custo, provisionamento ou exportação.

## Proposta concreta para aprovação

Destino escolhido: bucket privado Backblaze B2 compatível com S3, exclusivo
do proprietário, prefixo `vexo/production`. Faltam conta/bucket efetivos,
custodiante e cofre. Não foi criada conta nem contratado serviço.

Decisão recebida em 05/11: **usar a proposta B2**. Proposta concreta:
região US East, bucket privado sugerido `vexo-backups-producao` (disponibilidade
a confirmar) e prefixo `vexo/production`. A escolha não autoriza contratação,
ativação irreversível de Object Lock ou exportação. Faltam custodiante e cofre
da identidade privada, conta/destino efetivo e aprovação específica do piloto.
O canal de suporte/alertas também foi solicitado, sem pedir credenciais por chat.

- Criptografia local com age antes do upload, inclusive manifesto, paths do
  Storage, SQL e código implantado. Nenhum SQL em claro no disco.
- Cópia diária, retenção mínima de 14 dias com Object Lock GOVERNANCE; chave
  do executor sem excluir, contornar retenção ou configurar bucket. A ativação
  de Object Lock não pode ser desfeita: faz parte da aprovação do destino.
- Chave S3 restrita a bucket/prefixo com leitura para verificar o ciphertext
  enviado e escrita. Restauração usa outra chave, somente leitura.
- Executor recebe só o destinatário público age. Identidade privada em
  cofre do custodiante e cópia offline. Outra identidade para eventual chave
  raiz Supabase; não guardar as duas identidades no executor ou junto das cópias.
- Linux com Node >=20, bash, PostgreSQL client >=17, age, AWS CLI e Supabase CLI
  2.115.0. Usa o plano oficial de dump (--dry-run) com ferramentas nativas;
  não requer Docker Desktop. O laboratório CI usa PostgreSQL descartável.
- Staging efêmero fora de Git/OneDrive, permissões 0700/0600, executor sem
  set -x, sem upload automático de diretórios de backup como artefatos CI.

Preço reconferido em 05/11: B2 US$6,95/TB/mês, primeiros 10 GB gratuitos.
Exemplo de 5 GB por cópia ×14 =70 GB: aproximadamente **US$0,42/mês de
armazenamento** após franquia. Exclui impostos, câmbio, runner, chamadas não
gratuitas e egress Supabase. Não é proposta comercial fechada.
Consulta agregada de produção em 29/10: PostgreSQL 17.6, banco físico
16.419.987 bytes, 9 objetos/1.471.843 bytes, Vault 0 segredos e 0 labels de
criptografia pgsodium. Isso sugere volume pequeno; tamanho comprimido e uso
mensal só serão conhecidos no piloto aprovado. Não prometer custo total zero.

Fontes: [preço B2](https://www.backblaze.com/cloud-storage/pricing),
[Object Lock](https://www.backblaze.com/docs/cloud-storage-object-lock),
[chaves restritas](https://www.backblaze.com/docs/cloud-storage-application-keys),
[egress Supabase](https://supabase.com/docs/guides/platform/manage-your-usage/egress).

## Implementação e limites

Ficha concreta do piloto, escopo, campos de aprovação e aceite:
[backup-pilot-b2.md](backup-pilot-b2.md). Nenhum destino externo foi configurado
ou validado nesta etapa.

scripts/backup/export.mjs: snapshot read-only compartilhado entre schema e
dados; roles, schema/data filtrados pela CLI oficial, histórico de migrations,
Vault separado, arquivos do Storage e código Git do commit implantado. Cifra
cada componente, envia nomes únicos e baixa o ciphertext para comparar SHA-256.
Manifesto enviado por último. Recusa bucket público, retenção insuficiente,
origem divergente e pooler transacional (6543). Mudança de Storage durante o
export aborta o bundle. Objetos >64 MiB abortam até existir streaming; o
limite de imagem atual da aplicação é 5 MB.

O manifesto nunca declara restore aprovado automaticamente. ACL/Object Lock,
upload e readback contra B2 precisam de ensaio autorizado; o laboratório
não prova compatibilidade externa. Falhas de rede e particularidades do
provedor podem exigir ajuste antes de aceitar o primeiro backup.

Auth: preserva linhas e hashes de senha, mas recuperar o serviço também exige
SMTP, providers, redirects, configuração Auth e estratégia de sessões.
Customizações em schemas gerenciados devem ser conferidas pelas migrations
versionadas; não assumir que o filtro padrão inclui todo trigger customizado.
Storage exige arquivos e metadados: dump SQL sozinho não contém os arquivos.

Vault/TCE: a chave raiz de criptografia não está no dump. O exporter exige
recibo de escrow separado quando encontra segredos Vault ou labels TCE.
No estado observado (ambos zero), não exige exportar uma chave raiz sem uso.
**Antes de ativar integrações que armazenam tokens no Vault**, preparar e
validar esse escrow. vault-escrow.mjs cifra a raiz e verifica a cópia com
identidade distinta; só consulta a API real com aprovação específica.
API keys, signing keys do Auth e chave raiz Vault são credenciais diferentes.

## Configuração do executor (valores somente em cofre)

| Nomes | Uso |
| --- | --- |
| BACKUP_SOURCE_PROJECT_REF | vqbiurnfqkjkrenigxzv |
| BACKUP_SOURCE_DATABASE_URL | Direct/session pooler 5432; jamais argv/log |
| BACKUP_PGSSLROOTCERT_FILE | CA verificada; TLS verify-full |
| BACKUP_SOURCE_API_URL, BACKUP_SOURCE_SECRET_KEY | Mesmo projeto; key moderna sb_secret_ |
| BACKUP_OUTPUT_DIR, BACKUP_AGE_RECIPIENT | Staging protegido e destinatário público |
| BACKUP_DESTINATION | s3://BUCKET-APROVADO/vexo/production |
| BACKUP_RELEASE_COMMIT | SHA completo efetivamente implantado |
| BACKUP_S3_ENDPOINT, BACKUP_S3_REGION | Endpoint HTTPS e região do bucket |
| BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY | Chave restrita do executor |
| BACKUP_APPROVED_PROJECT_REF, BACKUP_APPROVED_DESTINATION, BACKUP_APPROVAL_REFERENCE | Correspondência exata com autorização registrada |
| BACKUP_VAULT_ESCROW_RECEIPT | Recibo verificado se Vault/TCE contiver dados cifrados |
| BACKUP_OPERATOR | Nome curto ou papel de quem executa (sem e-mail); vai para manifesto e recibo |

Flags de aprovação são guardas contra erro, não substituem autorização
humana. Não solicitar valores secretos por chat. Não usar env de produção
no workflow de pull requests.

Inspeção sem exportar:

```sh
node scripts/backup/export.mjs --plan
node scripts/backup/vault-escrow.mjs --plan
node scripts/backup/restore-lab.mjs --plan
```

Somente no runner aprovado, com configuração injetada pelo cofre:
`node scripts/backup/export.mjs --execute`. A primeira execução permanece
manual. Agendamento não foi ativado e depende do piloto completo.

## Restore isolado e aceite

1. Aprovar destino, orçamento, custodiante, janela, origem e projeto vazio de
   recuperação; dados reais no restore também precisam de autorização.
2. Preparar projeto isolado com egress bloqueado para e-mail, pagamentos,
   OAuth, cron e webhooks. Registrar PostgreSQL/extensões/configuração.
3. Registrar hash do manifesto em canal protegido separado. Baixar ciphertext;
   verificar hashes, posse das identidades e leitura dos objetos.
4. Restaurar roles, schema/customizações, histórico e dados conforme guia
   oficial. Se houver Vault/TCE, transferir a raiz antes da validação de
   descriptografia; trocar raiz de destino com dados pode torná-los ilegíveis
   e não é permitido neste ensaio.
5. Recriar configuração Auth/Storage, subir objetos e comparar hashes e
   contagens. Testar login sintético/senha preservada, RLS OWNER/STAFF/outra
   loja, catálogo, estoque, carrinho/pedido e histórico. Não chamar provedores
   com tokens recuperados. Invalidar sessões conforme plano.
6. Registrar duração, última cópia íntegra e RPO/RTO observados.
   Metas propostas: RPO24h/RTO4h; não demonstradas em produção.
7. Após aceite, aprovar rotina diária e canal de alerta. Alertar em job falho,
   upload/hash incompleto ou ausência de manifesto verificado há >26h.
   Simular falha e confirmar recebimento. Registrar restore mensal.
   Limpeza após retenção é tarefa separada do custodiante, nunca sync --delete.

Desde 12/12/2026, `restore-lab.mjs` também restaura um bundle **real**, mas
só num destino loopback vazio e só com a aprovação amarrada àquela execução
(`BACKUP_RESTORE_REAL_BUNDLE=1`, `BACKUP_RESTORE_APPROVED_RUN_ID` igual ao
`runId`, `BACKUP_RESTORE_APPROVED_SOURCE_REF` igual à origem,
`BACKUP_APPROVAL_REFERENCE`). Recusa bundle com segredos Vault (exige o
procedimento de chave raiz) e bundle sem inventário verificável. Não é
restauração do serviço em produção: o destino é sempre descartável.

## Procedimento exato do primeiro backup e da restauração descartável

Preparado em 12/12/2026. **Nada executado.** Cada passo 🔒 exige a
aprovação descrita em [backup-pilot-b2.md](backup-pilot-b2.md) (destino,
cofre, custodiante, executor, janela e teto de custo).

### O que o export registra

- Manifesto cifrado (`manifest.json.age`): componentes com SHA-256 e bytes
  em claro e cifrados, lista de migrations, inventário por tabela (contagem
  e digest das linhas, lidos **no mesmo snapshot** dos dumps), objetos do
  Storage com metadados, executor, referência da aprovação, commit
  implantado, commit da ferramenta, versão do Node, do PostgreSQL e do
  `pg_dump`, horários de início e fim.
- Recibo (`receipt.json`, fora do bundle, também impresso no fim): só
  agregados e hashes (quantidade de tabelas e linhas, digest do inventário,
  objetos e bytes, hashes dos ciphertexts e **hash do manifesto cifrado**).
  Não contém nomes de tabelas, paths, e-mails nem linhas. Guardar no canal
  protegido; o hash do manifesto é a âncora de confiança da restauração.

### Primeiro backup 🔒 (executor aprovado, nunca CI de PR)

1. Conferências sem dados: `node scripts/backup/export.mjs --plan`,
   `supabase --version` = 2.115.0, `pg_dump --version` ≥ 17, `age --version`,
   `aws --version`. Staging fora de Git/sincronização, `umask 077`.
2. Injetar pelo cofre os nomes da tabela acima, com
   `BACKUP_RELEASE_COMMIT` = SHA completo do deployment de produção na
   janela e `BACKUP_OPERATOR` preenchido. Nunca em argv, chat ou log.
3. Executar: `node scripts/backup/export.mjs --execute`.
4. Aceite do backup: saída com `"exportComplete":true` e
   `"remoteCiphertextVerified":true`; `vaultSecrets` igual a 0 (senão o
   export já teria parado pedindo escrow); `migrations.count` igual ao da
   produção na janela. Guardar a linha JSON do recibo no canal protegido.

### Restauração descartável 🔒 (nunca aponta para produção)

Destino: stack Supabase local **nova e vazia** (`supabase start` num
diretório sem `supabase link`, PostgreSQL 17), na VM isolada ou na máquina
aprovada pelo proprietário, sem portas públicas e com e-mail, pagamentos,
OAuth, cron e webhooks sem saída. As guardas recusam destino que não seja
loopback, destino igual à origem e destino com dados.

1. Baixar os ciphertexts com a chave **somente leitura** do bucket. O
   custodiante libera a identidade age apenas nesse executor.
2. Configurar `BACKUP_BUNDLE_DIR`, `BACKUP_AGE_IDENTITY_FILE`,
   `BACKUP_EXPECTED_MANIFEST_SHA256` (do recibo guardado, não do bucket),
   `BACKUP_SOURCE_DATABASE_URL` (só para a guarda de identidade; não há
   conexão com a origem), `BACKUP_TARGET_DATABASE_URL` (loopback da stack
   nova), `BACKUP_RESTORE_ISOLATED=1`, `BACKUP_RESTORE_REAL_BUNDLE=1`,
   `BACKUP_RESTORE_APPROVED_RUN_ID`, `BACKUP_RESTORE_APPROVED_SOURCE_REF`
   e `BACKUP_APPROVAL_REFERENCE`.
3. Banco: `node scripts/backup/restore-lab.mjs --execute`.
4. Conferência, **antes** dos objetos:
   `node scripts/backup/restore-lab.mjs --execute --verify`. Aceite:
   `"verified":true`, `tablesCompared` e `rowsCompared` iguais ao recibo,
   `expectedInventorySha256` igual a `tables.inventorySha256` do recibo e
   `"migrationsMatch":true`. Divergência lista só tabela e motivo.
5. Objetos: com `BACKUP_TARGET_API_URL` e `BACKUP_TARGET_SECRET_KEY` da
   stack local, `node scripts/backup/restore-lab.mjs --execute --objects`.
   Aceite: `"verifiedAll":true`, `objects` e `plaintextBytes` iguais ao recibo.
   Sem stack de Storage, `--objects --check-only` só decifra e confere.
6. Jornadas com identidades e lojas sintéticas aprovadas (login com hash
   preservado, RLS entre lojas, anônimo sem carrinhos), sem usar senha ou
   sessão de cliente real e sem chamar provedores.
7. Registrar início e fim (RTO), idade da cópia (RPO) e resultado. Destruir
   a stack e o staging decifrado; revogar acessos temporários.

O mesmo caminho de comandos (`--execute`, `--verify`, `--objects`) roda em
todo PR no job `rehearsal`, com serviços Supabase reais e dados sintéticos,
e no job `recovery-lab`, com PostgreSQL e age reais.

## Critérios verificáveis de aceite

Cada critério é aprovado/reprovado por um número ou hash, nunca por
impressão. Referência somente leitura da produção em **08/11/2026**
(recontar na janela; divergência sem explicação reprova):

| Item | Referência 08/11 | Critério de aceite no restore isolado |
| --- | --- | --- |
| Migrations | 123, última `20261026210716` (128 após o release) | lista idêntica, mesma ordem |
| Banco | PostgreSQL 17.6, 16 MB | versão major igual; restore sem erro |
| Usuários Auth | 6 | contagem igual; login de identidade sintética aprovada com hash preservado |
| Lojas / produtos / pedidos / clientes | 5 / 11 / 10 / 1 (12/12: 6 lojas, 10 pedidos) | `restore-lab.mjs --verify`: contagem e digest de **todas** as linhas iguais em cada tabela de `public`/`private` e nas tabelas Auth/Storage/migrations do inventário |
| Auditoria | 183 linhas | contagem igual; última linha com mesmo `created_at` |
| Storage | 9 objetos, 1.471.843 bytes (tenant-media 4, product-media 5) | mesma quantidade, mesmos bytes, SHA-256 de cada objeto igual ao manifesto |
| Vault | 0 segredos | 0; se >0, exige escrow aprovado antes do export |
| Integridade do bundle | — | todo ciphertext relido com SHA-256 igual; manifesto cifrado publicado por último |
| Isolamento | — | nenhum e-mail, webhook, OAuth, cron ou pagamento disparado durante o restore |
| RLS | — | anon sem carrinhos/pedidos; dono de uma loja não vê outra |
| RPO | meta proposta 24 h | idade da cópia restaurada registrada |
| RTO | meta proposta 4 h | início→fim do restore registrado |

Regra do release: nenhuma migration de produção sem um export **da própria
janela** com readback aprovado pelos critérios de integridade acima. O
projeto está no plano gratuito do Supabase: sem PITR e sem backup diário
baixável da plataforma — o export externo é o único ponto de retorno de dados.

## Evidências e gate

[CI 40810300128](https://github.com/jonathagandrade-157/Vexo/actions/runs/40810300128),
commit 9814a61: roundtrip PostgreSQL nativo + age real em 6,96 segundos,
hash de senha preservado, RLS dono/outra identidade, histórico de migrations,
binary packaging, chave errada e corrupção rejeitadas. Auth/Vault são fixtures
SQL/pgcrypto; não são prova dos serviços Supabase nem do transporte externo.
Uma rodada posterior cobre recusa de escrow ausente e Vault vazio.

| Aceite de produção | Estado |
| --- | --- |
| Destino privado, região, custodiante, custo e aprovação | Pendente |
| Exportação e readback externos íntegros | Não executados |
| Restore Supabase isolado com Auth/Storage | Não executado |
| Vault/TCE quando usado | Escrow obrigatório; atualmente sem dados |
| Recorrência, retenção e alerta demonstrados | Pendente |
| RPO/RTO reais | Não medidos |

Referência: [guia oficial de backup/restore, Vault e migrations](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).
