# JON-262 — capturas da tela de canais

Base: `origin/claude/charming-ride-d4le4e` (b52b68c) + commit bde8f20. Supabase local descartável, conexão sintética do Mercado Livre.
Perfis: `chromium` (1280 px) e `mobile-360` (360 px). `envio-desligado` = opção da conexão desligada; `envio-ligado` = opção ligada.

- `servidor-ligado/`: chave global `SALES_CHANNEL_STOCK_PUBLISH=enabled`. Desligado: "o saldo do Only Seller não é enviado". Ligado: "o Only Seller atualiza a quantidade dos anúncios vinculados".
- `servidor-desligado/` (padrão do ambiente): desligado = "indisponível neste ambiente"; ligado na conexão = "ainda não liberado neste ambiente: por enquanto o saldo do Only Seller não é enviado".
