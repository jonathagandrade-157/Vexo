/**
 * Integrações da plataforma (I-1): quais chaves do ambiente estão presentes. Só diz "configurada" ou "falta configurar",
 * pela presença das variáveis; o valor, ou qualquer pedaço dele, nunca sai daqui. Os nomes das variáveis aparecem porque
 * são o "como configurar" (não são segredo).
 */

export type IntegrationState = "configured" | "missing" | "not_built" | "no_credential";

export interface IntegrationSpec {
  id: string;
  name: string;
  /** Todas precisam estar presentes e não vazias. */
  required: readonly string[];
  /** O que a loja ganha quando está configurada. */
  unlocks: string;
  /** Onde e como configurar (sem valores). */
  howTo: string;
}

export interface IntegrationStatus {
  id: string;
  name: string;
  state: IntegrationState;
  unlocks: string;
  howTo: string;
  /** Nomes das variáveis que faltam (nunca valores). */
  missing: string[];
}

const SET_IN_ENV = "Defina as variáveis no ambiente de produção do projeto (Vercel → Settings → Environment Variables) e faça um novo deploy.";

export const INTEGRATION_SPECS: readonly IntegrationSpec[] = [
  {
    id: "vercel-domains",
    name: "Vercel — domínios próprios",
    required: ["VERCEL_API_TOKEN", "VERCEL_PROJECT_ID", "VERCEL_TEAM_ID"],
    unlocks: "Conectar o domínio próprio da loja à Vercel com um clique, sem a equipe mexer no painel da Vercel.",
    howTo: `${SET_IN_ENV} O token deve ter escopo só no time da plataforma.`,
  },
  {
    id: "mercado-livre",
    name: "Mercado Livre — app de canais",
    required: ["MERCADO_LIVRE_CLIENT_ID", "MERCADO_LIVRE_CLIENT_SECRET"],
    unlocks: "O lojista conecta a conta do Mercado Livre e a plataforma importa os pedidos (somente leitura).",
    howTo: `${SET_IN_ENV} Cadastre no app do Mercado Livre o endereço de retorno /api/oauth/mercadolivre/callback do site.`,
  },
  {
    id: "shopee",
    name: "Shopee — app de canais",
    required: ["SHOPEE_PARTNER_ID", "SHOPEE_PARTNER_KEY"],
    unlocks: "O lojista conecta a conta da Shopee e a plataforma recebe os pedidos por notificação.",
    howTo: `${SET_IN_ENV} Cadastre /api/webhooks/shopee como endereço de notificação no console da Shopee.`,
  },
  {
    id: "tiktok-shop",
    name: "TikTok Shop — app de canais",
    required: ["TIKTOK_SHOP_APP_KEY", "TIKTOK_SHOP_APP_SECRET", "TIKTOK_SHOP_SERVICE_ID"],
    unlocks: "O lojista conecta a conta do TikTok Shop e a plataforma importa pedidos e catálogo (somente leitura).",
    howTo: SET_IN_ENV,
  },
  {
    id: "billing-gateway",
    name: "Gateway de cobrança (assinaturas)",
    required: ["ASAAS_API_KEY", "ASAAS_API_URL", "ASAAS_WEBHOOK_TOKEN"],
    unlocks: "Cobrar a assinatura do lojista e receber a confirmação de pagamento. Sem isto não há cobrança real.",
    howTo: `${SET_IN_ENV} Use a chave de teste fora da produção e cadastre o mesmo token no webhook do gateway.`,
  },
  {
    id: "payments",
    name: "Mercado Pago — pagamentos das lojas",
    required: ["MERCADO_PAGO_CLIENT_ID", "MERCADO_PAGO_CLIENT_SECRET", "MERCADO_PAGO_WEBHOOK_SECRET", "OAUTH_STATE_SECRET"],
    unlocks: "O lojista conecta a própria conta e o checkout da vitrine recebe com Pix e cartão.",
    howTo: SET_IN_ENV,
  },
  {
    id: "shipping",
    name: "Melhor Envio — frete",
    required: ["MELHOR_ENVIO_CLIENT_ID", "MELHOR_ENVIO_CLIENT_SECRET", "OAUTH_STATE_SECRET"],
    unlocks: "Cotação de frete no checkout e conexão da conta de envio do lojista.",
    howTo: SET_IN_ENV,
  },
  {
    id: "transactional-email",
    name: "E-mail transacional",
    required: ["RESEND_API_KEY"],
    unlocks: "E-mails de pedido recebido, código de redefinição de senha e avisos da conta. Sem isto os envios são pulados.",
    howTo: `${SET_IN_ENV} EMAIL_FROM é opcional e só vale com domínio verificado no provedor.`,
  },
  {
    id: "sentry",
    name: "Sentry — erros da plataforma",
    required: ["NEXT_PUBLIC_SENTRY_DSN"],
    unlocks: "A equipe enxerga os erros de produção com dados sensíveis já removidos.",
    howTo: `${SET_IN_ENV} SENTRY_ORG, SENTRY_PROJECT e SENTRY_AUTH_TOKEN só servem para subir os mapas do código no build.`,
  },
  {
    id: "cron",
    name: "Rotinas agendadas",
    required: ["CRON_SECRET"],
    unlocks: "Conciliar pagamentos perdidos e rodar as rotinas automáticas da plataforma.",
    howTo: SET_IN_ENV,
  },
];

/** IA e consulta de código de barras ainda não existem no produto: a central mostra isso com clareza, sem inventar variável. */
const NOT_BUILT: readonly Omit<IntegrationStatus, "state" | "missing">[] = [
  {
    id: "ai",
    name: "Inteligência artificial",
    unlocks: "Ainda não existe no produto: nenhum recurso usa IA hoje. Quando existir, a chave entra aqui e na janela do cofre (I-2).",
    howTo: "Nada a configurar agora.",
  },
  {
    id: "barcode-lookup",
    name: "Consulta de código de barras",
    unlocks: "Ainda não existe no produto: o cadastro aceita o código digitado ou lido, sem consultar serviço externo.",
    howTo: "Nada a configurar agora.",
  },
];

/** Recursos que dependem de um serviço externo mas não de chave nem de conta da plataforma: a central mostra "sem chave necessária". */
const NO_CREDENTIAL: readonly Omit<IntegrationStatus, "state" | "missing">[] = [
  {
    id: "catalog-feed",
    name: "Catálogo para Google e Meta",
    unlocks: "O arquivo de catálogo de cada loja para o Google Merchant Center e o Catálogo da Meta. É gerado pela plataforma; o lojista cola o link lá.",
    howTo: "Nada a configurar. Liga e desliga por plano em Planos → Matriz (recurso «Catálogo para Google e Instagram»).",
  },
];

function present(env: Record<string, string | undefined>, name: string): boolean {
  return (env[name] ?? "").trim().length > 0;
}

/** Função pura: recebe o ambiente e devolve só estado e nomes de variáveis que faltam. Nunca copia um valor. */
export function evaluateIntegrations(env: Record<string, string | undefined>, overrides: Partial<Record<string, boolean>> = {}): IntegrationStatus[] {
  const real = INTEGRATION_SPECS.map((spec): IntegrationStatus => {
    const missing = spec.required.filter((name) => !present(env, name));
    const forced = overrides[spec.id];
    const configured = forced ?? missing.length === 0;
    return { id: spec.id, name: spec.name, state: configured ? "configured" : "missing", unlocks: spec.unlocks, howTo: spec.howTo, missing: configured ? [] : missing };
  });
  return [
    ...real,
    ...NO_CREDENTIAL.map((item): IntegrationStatus => ({ ...item, state: "no_credential", missing: [] })),
    ...NOT_BUILT.map((item): IntegrationStatus => ({ ...item, state: "not_built", missing: [] })),
  ];
}
