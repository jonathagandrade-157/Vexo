# I-2 — Cofre das chaves da plataforma (desenho, ameaças e plano de volta)

Rascunho para a janela de migration. **Nada aqui foi aplicado.** O SQL está em `docs/drafts/platform-vault.sql`. Hoje as chaves
vivem nas variáveis de ambiente do projeto e a tela de Configurações só mostra "configurada / falta configurar" (I-1).

## O que muda para o MASTER
Em Configurações → Integrações da plataforma, cada chave secreta ganha **Definir**, **Trocar** e **Remover**. O campo é só de
escrita: depois de salvo, a tela nunca mostra o valor, nem parte dele. Antes de gravar, a pessoa digita a senha de novo.

## Como funciona
1. **Catálogo fechado** (`platform_secret_keys`): só as chaves listadas podem ser gravadas. Identificadores que não são segredo
   (ids de projeto, DSN) continuam em variável de ambiente.
2. **Metadados** (`platform_secrets`): qual chave, quando, por quem, quantas trocas. O valor fica em `vault.secrets`, criptografado.
   Nenhum hash, nenhum final do valor é copiado.
3. **Escrita** por duas funções `security definer` (`master_set_platform_secret`, `master_remove_platform_secret`): exigem
   `private.is_platform_master()` (suporte é recusado), senha confirmada nos últimos 5 minutos (carimbo `amr` do JWT) e chave
   do catálogo. A tabela não tem INSERT/UPDATE/DELETE para ninguém.
4. **Leitura** só por `private.read_platform_secret`, executável apenas por `service_role`, chamada no servidor por
   `lib/platform-secrets.ts` (a escrever na janela): cofre primeiro, **variável de ambiente como reserva**, cache curto em
   memória (60 s) para não consultar o banco a cada requisição, nunca logado e nunca enviado ao navegador.
5. **Auditoria** (`PLATFORM_SECRET_SET`, `_ROTATED`, `_REMOVED`) por `private.log_audit`, com a chave e o ator, **sem valor**.
6. **Tela**: o estado "configurada" passa a significar "no cofre ou na variável de ambiente", e a linha mostra de onde vem.

## Modelo de ameaça
| Ameaça | Defesa |
|---|---|
| Suporte ou lojista tenta gravar/ler | `is_platform_master()` nas funções; sem SELECT no valor para `authenticated`; só `service_role` lê |
| Sessão de master roubada (cookie) | Reautenticação por senha em até 5 min, conferida no banco; 2FA do master (K2/K11) vale antes; a tela não devolve o valor, então o roubo da sessão não vaza chaves antigas |
| Valor aparece em log, Sentry ou auditoria | Auditoria só com nome da chave; o Sentry já remove campos sensíveis por nome (`scrub-event`); a ação do servidor nunca loga o argumento |
| Injeção de nome de chave | Catálogo fechado + `check` de formato; nome não vira identificador SQL |
| Tabela de metadados vira vazamento | Só nome, data e ator; RLS só para administradores da plataforma |
| Troca derruba a plataforma (valor errado) | Troca cria o segredo novo antes de apagar o antigo, na mesma transação; reserva em variável de ambiente enquanto existir; a tela orienta a testar a integração logo depois |
| Leitura em excesso / cache velho | Cache de 60 s; troca zera o cache do processo que gravou e os demais expiram sozinhos |
| Quem acessa o banco direto (dono) | Fora do escopo: o dono do projeto já lê o cofre pelo Supabase; o ganho aqui é tirar o valor da tela, do histórico do painel da Vercel e do alcance do suporte |

## Antes de aplicar (ordem de `docs/runbooks/controlled-release.md`: migration primeiro, código depois)
1. Conferir `supabase_vault` ativo e o formato de `amr` no GoTrue em uso; testar `recent_password_login` com uma sessão real de homologação.
2. Migration na janela, **com o GO do dono**. Sem GRANT direto em produção fora da migration.
3. Código (`lib/platform-secrets.ts`, ações e tela) só depois; até lá a variável de ambiente continua mandando.
4. Migrar uma chave de cada vez, começando pela menos crítica (e-mail), conferindo a integração antes de apagar a variável.

## Plano de volta
Enquanto a variável de ambiente existir, desligar o cofre é só remover a chave dele (a leitura cai na variável). Para desfazer de
vez: as linhas `drop`/`delete` no fim de `platform-vault.sql`. Remover as variáveis de ambiente só **depois** de uma semana
estável no cofre, e guardando o valor antigo no gerenciador de senhas do dono até lá.

## Testes a escrever na janela
Unitários do cache e da reserva; e2e em banco descartável com o rascunho aplicado (`E2E_APPLY_SQL_DRAFTS=1`): suporte recusado,
senha velha recusada, valor nunca na página nem na auditoria, troca e remoção, leitura só pelo servidor.
