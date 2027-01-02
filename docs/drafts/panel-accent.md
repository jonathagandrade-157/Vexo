# J-2 — paleta de destaque por loja (desenho e plano de volta)

Rascunho para a janela de migration. **Nada aqui foi aplicado.** `supabase/migrations/20270102135000_panel_accent.sql` (paleta da loja) e
`supabase/migrations/20270102121000_platform_settings.sql` (padrão da plataforma, que já existia como rascunho) foram exercitados só em banco local
descartável por `tests/sql-drafts/panel-accent-draft.test.ts` (22 casos, cada um numa transação desfeita; 8 mutantes do SQL mortos).

## Decisão: por loja, não por pessoa
O dono da loja pediu "a cara do meu painel". A escolha **pessoal** já existe e é por aparelho (cookie, J-1). O que faltava é
um **padrão da loja**: quem entra pela primeira vez, ou em outro aparelho, vê a paleta que a loja definiu. Guardar por pessoa no
banco exigiria tabela nova (`member_preferences`), uma linha por membro e uma leitura a mais em todo carregamento do painel; por
loja é uma coluna nullable que o painel **já lê** (a loja é carregada em todo request), sem consulta extra e sem tabela nova.

## Precedência (o código aplica, da mais forte para a mais fraca)
| # | Fonte | Onde |
|---|---|---|
| 1 | escolha da pessoa neste aparelho | cookie `os_accent_p_<id>` (J-1, sem mudança) |
| 2 | paleta da loja | `tenants.panel_accent` (**este rascunho**) |
| 3 | padrão da plataforma | `platform_settings.default_accent_painel` (MASTER) |
| 4 | vermelho Only Seller | constante do código |

A área do master não muda: usa 1 → `default_accent_master` → vermelho (a loja não existe ali).

Valor desconhecido em qualquer nível (paleta removida do código, lixo) cai para o nível seguinte, nunca quebra o painel:
`parseAccentChoice` já faz isso para o cookie e recebe o `fallback` montado em cadeia (loja → plataforma).

## Banco
* `tenants.panel_accent text null`, sem default (NULL = "a loja não definiu"). O `ADD COLUMN` nullable não reescreve a tabela.
* CHECK só de **formato** (`^[a-z]{3,16}$`): o banco não conhece a lista de paletas, para acrescentar uma no código sem migration.
  Aceita `store` ("usar as cores da minha loja", derivada de `primary_color`).
* Escrita pela policy que já existe ("settings.update"): administrador/dono da loja sim; gerente, dono de outra loja e quem não é de
  loja nenhuma, não (testado, 0 linhas). Nenhum GRANT novo.
* `anon` não lê a coluna (a vitrine nunca mostra a paleta do painel); testado, `42501`.
* Auditoria em trigger próprio `TENANT_PANEL_ACCENT_UPDATED`, antes/depois/autor, só quando o valor muda.
* `platform_settings`: só o MASTER grava (RLS + sem DELETE), suporte da plataforma só lê, `anon` nem lê, chave e formato fechados
  no CHECK, `updated_by`/`updated_at` carimbados pelo banco, auditoria com `tenant_id` nulo (tudo testado pela primeira vez em banco).

## Código (só depois da janela)
1. Carregar `panel_accent` junto da loja já carregada; montar `fallback = store.panel_accent válido ?? plataforma`.
2. Em Configurações → Aparência do painel: botão "Usar como padrão da loja" ao lado da escolha pessoal (só com `settings.update`),
   e "Voltar ao padrão da plataforma".
3. Sem o SQL, o botão não aparece e a precedência tem só 1, 3 e 4 — o painel continua igual ao de hoje.

## Antes de aplicar e plano de volta
Migration antes do código (`docs/runbooks/controlled-release.md`), com o GO do dono; atualizar as contagens da janela.
Volta, enquanto o código novo não subir: `drop trigger audit_tenant_panel_accent`, `drop function private.audit_tenant_panel_accent()`,
`alter table public.tenants drop column panel_accent`. Depois que subir, voltar o código junto (a tela deixaria de gravar).
