# Rascunhos para a janela de migration

SQL e desenhos que **não foram aplicados** e **não estão em `supabase/migrations/`**. Cada arquivo diz o que
destrava, o que o código faz hoje sem ele e o que conferir antes de virar migration (ordem em
`docs/runbooks/controlled-release.md`: migration primeiro, código depois). Nada aqui roda em produção. Só roda em teste o que o próprio arquivo disser (ex.: `platform-settings.sql`, aplicado num banco descartável só quando o runner do e2e é ligado com `E2E_APPLY_SQL_DRAFTS=1`, o que só o job `supabase-http` faz; a réplica de homologação nunca aplica rascunho, e `tests/unit/e2e-sql-drafts-guard.test.ts` trava isso).
