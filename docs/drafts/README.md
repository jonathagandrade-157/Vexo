# Rascunhos para a janela de migration

SQL e desenhos que **não foram aplicados** e **não estão em `supabase/migrations/`**. Cada arquivo diz o que
destrava, o que o código faz hoje sem ele e o que conferir antes de virar migration (ordem em
`docs/runbooks/controlled-release.md`: migration primeiro, código depois). Nada aqui roda em produção. Só roda em teste o que o próprio arquivo disser (ex.: `platform-settings.sql`, aplicado num banco descartável pelo e2e `panel-accent-platform.spec.ts`).
