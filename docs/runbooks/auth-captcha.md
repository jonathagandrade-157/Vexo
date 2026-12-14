# CAPTCHA (Cloudflare Turnstile) no login, cadastro e recuperação de senha

Decisão do proprietário em 14/12/2026: adotar o Turnstile para conter robôs
nos formulários públicos de Auth com poucas chamadas de API.

## Como funciona

- O widget aparece em `/login`, `/cadastro` (só na criação da conta),
  `/recuperar-senha` e no reenvio de `/confirmar-email`
  (`components/auth/turnstile-widget.tsx`). O script
  `challenges.cloudflare.com/turnstile/v0/api.js` só é carregado nessas páginas.
- O formulário envia o token no campo `cf-turnstile-response`. A Server
  Action (`features/auth/actions.ts`) repassa o token ao Supabase em
  `options.captchaToken`.
- **Quem verifica o token é o Supabase Auth.** O VEXO não guarda a chave
  secreta do Turnstile e não faz chamada extra de verificação. Como a
  verificação fica no provedor, ela vale também para quem chama a API de Auth
  direto com a chave pública, sem passar pelo site.
- Com a site key configurada, um envio sem token é recusado na própria
  Server Action, **antes** do limitador (`check_rate_limit`) e antes de
  qualquer chamada ao Supabase: robô simples não gera consulta ao banco nem
  à API.
- Se o Supabase recusar o token (`captcha_failed`), a tela pede para refazer
  a verificação. A mensagem não revela se o e-mail existe: na recuperação e
  no reenvio, os demais erros continuam com a resposta genérica de sempre.
- Tokens valem uma vez só; o widget pede um novo a cada resposta da action.
- Sem `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, nada muda: sem widget, sem exigência
  de token, sem script de terceiros.
- CSP (report-only): `script-src` e `frame-src` incluem
  `https://challenges.cloudflare.com`. `connect-src` não muda.

## Ordem de ativação (cada passo depende de autorização do proprietário)

A ordem importa: ligar o CAPTCHA no Supabase **antes** de o site enviar o
token bloqueia todos os logins.

1. **Cloudflare:** criar um widget Turnstile (modo *Managed*) com os
   hostnames de produção (`vexoecommerce.vercel.app` e os domínios próprios
   em uso). Guardar a **chave secreta** no cofre; ela nunca vai para a Vercel
   nem para o repositório.
2. **Vercel, Production:** criar `NEXT_PUBLIC_TURNSTILE_SITE_KEY` com a site
   key (pública). Em **Preview**, usar a chave de teste da Cloudflare
   `1x00000000000000000000AA` (sempre passa) ou deixar sem valor.
3. **Deploy** de produção, a partir do merge deste PR. A variável
   `NEXT_PUBLIC_*` é embutida no build, então criar a variável sem um build
   novo não tem efeito.
4. **Conferir em produção, com o CAPTCHA ainda desligado no Supabase:** o
   widget aparece nas quatro telas e login, cadastro e recuperação funcionam.
   Nessa fase o Supabase ainda ignora o token.
5. **Supabase:** Authentication → Bot and Abuse Protection → *Enable CAPTCHA
   protection* → provedor Turnstile → colar a chave secreta.
6. **Conferir de novo:** login com conta de teste, recuperação de senha e
   reenvio de confirmação. Conferir também que o link de confirmação de
   e-mail (`/auth/confirm`, `verifyOtp`) continua funcionando.

## Rollback

- Problema depois do passo 5: desligar *Enable CAPTCHA protection* no
  Supabase. O efeito é imediato e não precisa de deploy.
- Problema no widget (passos 2 a 4): remover `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
  na Vercel e fazer redeploy, ou promover o deployment anterior.

## Cuidados

- Com o CAPTCHA ligado no Supabase, **qualquer** login por senha, cadastro,
  recuperação ou reenvio feito na API de Auth exige token, inclusive scripts.
  Os testes do CI usam Supabase local, sem CAPTCHA, e não são afetados. Um
  roteiro automatizado contra produção (por exemplo, a compra sintética) pode
  ser desafiado pelo widget e precisa ser planejado para isso.
- Bloqueadores de anúncio e redes que bloqueiam `challenges.cloudflare.com`
  impedem o widget; a tela mostra o aviso para recarregar ou liberar o site.
- As operações administrativas com a chave de serviço (convites, Master) não
  passam pelo CAPTCHA.

## Validação deste PR

- Unitários: `tests/unit/auth-captcha.test.ts` cobre a trava local, o repasse
  do token nas quatro actions, a recusa `captcha_failed`, a manutenção das
  mensagens genéricas, o widget sem e com site key, e a CSP.
- Navegador, build de produção com a chave de teste e um Turnstile e um
  Supabase falsos (o ambiente de validação não alcança a Cloudflare):
  12/12 verificações. Envio sem token recusado sem chamar o Supabase; token
  entregue em `gotrue_meta_security.captcha_token` no login, cadastro,
  recuperação e reenvio; recusa do CAPTCHA com mensagem própria; widget
  reiniciado após cada resposta.
- Ainda **não** validado: o widget real da Cloudflare e a verificação real
  do Supabase. Isso só acontece nos passos 4 e 6 acima.
