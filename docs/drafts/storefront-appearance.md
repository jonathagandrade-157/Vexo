# Parte E — modelo `casa` e personalização ampliada da vitrine (desenho e plano de volta)

Rascunho para a janela de migration. **Nada aqui foi aplicado.** O SQL está em `supabase/migrations/20270102134000_storefront_appearance.sql` e foi
exercitado só em banco local descartável (`tests/sql-drafts/storefront-appearance-draft.test.ts`, 28 casos, cada um numa transação
desfeita). Hoje o lojista escolhe só um modelo, a cor primária e a secundária.

## O que muda para o lojista
Em Aparência → "Qual é o estilo da sua loja?": o modelo **Casa** (ambiente em destaque, medidas na ficha) e, abaixo do seletor de
modelo, cinco escolhas simples, todas com prévia real antes de salvar:

| Escolha | Valores (ids no banco) | Padrão |
|---|---|---|
| Par de fontes | `padrao` (Geist + Geist), `classica` (serifada nos títulos), `moderna` (geométrica nos títulos), `elegante` (serifada de alto contraste) | o do modelo |
| Formato da foto no cartão | `1:1`, `3:4`, `4:5` | o do modelo |
| Cantos | `reto`, `suave`, `redondo` | o do modelo |
| Densidade | `compacta`, `confortavel`, `espacosa` | `confortavel` |
| Estilo do cabeçalho | `classico` (logo à esquerda), `centralizado`, `minimo` (só logo e ícones) | o do modelo |

Chave ausente = o padrão do modelo (por isso `{}` é um valor válido e toda loja existente continua igual).

## Como fica no banco
1. `tenants.storefront_template`: o CHECK passa a aceitar `casa` e mais 5 ids da C-2 (`infantil`, `pets`, `joias`, `produto_unico`,
   `atacado`). Os 5 extras entram já agora **para não exigir uma segunda janela**; o banco aceitar mais do que a tela oferece é
   inofensivo (a lista da tela é do código). **Decisão do CEO:** confirmar esses 5 ids ou tirá-los da lista antes da janela.
2. `tenants.appearance_settings jsonb not null default '{}'`, validado **no CHECK da própria coluna** (sem função em `private`: o
   CHECK roda com os privilégios de quem grava e `authenticated` não tem USAGE em `private`): só as 5 chaves, só texto, só valores
   da lista, no máximo 512 bytes, nunca `null`, array ou objeto aninhado. É o que protege contra um cliente malicioso chamando a
   API do Supabase direto, sem passar pela tela.
3. Leitura pública: a coluna entra no GRANT de colunas de `anon` (a vitrine lê como anon). PIX, endereço e dono continuam fora.
4. Escrita: a policy que já existe ("settings.update") cobre a coluna nova. Nenhum GRANT de escrita novo.
5. Auditoria: trigger próprio `TENANT_APPEARANCE_SETTINGS_UPDATED` (antes e depois, autor); a função `audit_tenant_changes` é uma
   cadeia `elsif` de um evento por UPDATE e não é reescrita.

## Como a vitrine usa (código, só depois da janela)
* Cada opção vira um atributo `data-*` no elemento raiz da vitrine (`data-corners="redondo"` etc.) e as variáveis CSS
  (`--radius-card`, `--card-aspect`, `--space-density`...) mudam por seletor de atributo: **sem folha de estilo nova, sem JS no
  caminho crítico, CLS 0**, como a J-1 fez com os acentos do painel. A lista de valores vem de uma constante única do código, com o
  teste de deriva (`tests/unit/storefront-appearance-draft.test.ts`) garantindo que o app nunca oferece o que o banco recusa.
* Fontes: `next/font` auto-hospedadas, **só o par escolhido é carregado** (peso e LCP: até 2 arquivos `woff2` por par, `display:
  swap` com métricas ajustadas para não deslocar o layout).
* O formato do cartão reserva a proporção com `aspect-ratio`, então trocar de `1:1` para `4:5` não desloca nada depois da foto.
* Valor desconhecido (lixo legado, banco mais novo que o código) cai no padrão do modelo: nunca quebra a vitrine.

## Antes de aplicar (ordem de `docs/runbooks/controlled-release.md`: migration primeiro, código depois)
1. **GO do dono** e janela. Sem GRANT direto em produção fora da migration.
2. Conferir que nenhuma loja tem `storefront_template` fora da lista nova (a validação do CHECK falha se tiver) e que nenhuma tem
   `appearance_settings` (a coluna nasce vazia).
3. Migration (este arquivo vira `supabase/migrations/<data da janela>_storefront_appearance.sql`; atualizar as contagens em
   `docs/runbooks/controlled-release.md` e em `tests/unit/release-window.test.ts`), depois o código. Até o código subir, nada muda
   para o lojista.
4. O `ALTER TABLE ... ADD COLUMN ... DEFAULT '{}'` com default constante não reescreve a tabela (PostgreSQL 11+); as duas
   validações de CHECK varrem `tenants` uma vez cada (tabela pequena).

## Plano de volta
Enquanto o código novo não subir, o rollback é só SQL:
```sql
-- 1) quem usa um modelo novo volta ao padrão
update public.tenants set storefront_template = 'commerce'
 where storefront_template in ('casa', 'infantil', 'pets', 'joias', 'produto_unico', 'atacado');
-- 2) a regra antiga
alter table public.tenants drop constraint tenants_storefront_template_check;
alter table public.tenants add constraint tenants_storefront_template_check
  check (storefront_template in ('commerce','premium','minimal','editorial','fashion','mercado','tecnologia','beleza'));
-- 3) a coluna e o trigger
drop trigger if exists audit_tenant_appearance_settings on public.tenants;
drop function if exists private.audit_tenant_appearance_settings();
revoke select (appearance_settings) on public.tenants from anon;
alter table public.tenants drop column appearance_settings;
```
Depois que o código subir, o passo 1 também exige voltar a versão do código (o seletor ofereceria `casa` a uma loja que o banco já
recusa). A linha `TENANT_APPEARANCE_SETTINGS_UPDATED` em `audit_logs` fica como histórico.

## Modelo de ameaça (curto)
| Ameaça | Defesa |
|---|---|
| Cliente grava JSON arbitrário pela API (XSS por CSS/HTML, estouro de tamanho) | CHECK no banco: 5 chaves, valores fechados, 512 bytes; o valor só vira atributo `data-*` e variável de lista fechada, nunca CSS livre |
| Lojista A altera a aparência da loja B | policy `settings.update` já existente por linha (testado: dono da B e quem não é de loja nenhuma afetam 0 linhas) |
| `anon` lê ou grava além do necessário | só a coluna nova entra no GRANT de leitura (testado: PIX, endereço e dono seguem sem SELECT); `anon` sem UPDATE |
| Mudança sem rastro | trigger de auditoria com antes e depois (testado: só quando o valor muda) |

## O que falta (fora desta entrega)
Código do seletor, o registro do modelo `casa` (página, cartão e carrinho, com ambiente em destaque e medidas na ficha), as
variáveis CSS, as fontes e os e2e/capturas: tudo depende da migration e fica para depois do GO. A C-2 usa esta mesma migration.
