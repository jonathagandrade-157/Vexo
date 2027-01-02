import { z } from "zod";
import { pickConfiguredKey } from "@/lib/env-keys";

/**
 * Typed, validated access to environment variables (architecture §23).
 *
 * Only variables actually wired up in the current stage are declared here.
 * Each later stage adds its own variables to the relevant schema below
 * instead of pre-declaring secrets for features that don't exist yet.
 *
 * Parsing is lazy (first access, memoized) so importing this module never
 * throws at build time or in a context where env vars are legitimately
 * absent (e.g. `next lint`) — it only throws when a value is actually read.
 */

const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  NEXT_PUBLIC_SITE_URL: z.string().url(),
  NEXT_PUBLIC_STOREFRONT_DOMAIN_SUFFIX: z.string().min(1),
});

// Segredos gerais do servidor — exigidos por qualquer fluxo essencial
// (auth, cadastro, trial, onboarding), nunca só por causa de uma
// integração opcional que o tenant pode nem ter configurado ainda.
const serverSchema = z.object({
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  // Etapa 3: HMAC key for hashing CPF/CNPJ before it ever touches the
  // database (architecture §13) — lib/security/hash-identifier.ts.
  TRIAL_HASH_SECRET: z.string().min(16),
  // Chave dedicada (opcional) para o token de acesso da confirmação de
  // pedido (lib/security/order-access-token.ts). Ausente, a chave é
  // derivada de TRIAL_HASH_SECRET com contexto próprio — nunca reutilizada
  // crua. Trocar o valor invalida todos os links de confirmação emitidos.
  ORDER_ACCESS_SECRET: z.string().min(32).optional(),
});

// Etapa 11: Mercado Pago OAuth (arquitetura §11) — schema separado do
// `serverSchema` acima de propósito (achado da investigação do ERROR
// 85129527 em produção): `getServerEnv()` validava as duas listas juntas,
// então cadastro/login/onboarding — que nunca tocam em Mercado Pago —
// quebravam em produção sempre que essas credenciais não estavam
// configuradas ainda. Só é lido por código que de fato vai usar a
// integração (lib/payments/registry.ts, o Route Handler de callback OAuth,
// e a Server Action que inicia a conexão) — nunca pelo fluxo de
// auth/cadastro/trial.
const mercadoPagoServerSchema = z.object({
  // Nunca NEXT_PUBLIC_* (client_id só é usado para montar a URL de
  // autorização inteiramente no servidor, antes do redirect).
  MERCADO_PAGO_CLIENT_ID: z.string().min(1),
  MERCADO_PAGO_CLIENT_SECRET: z.string().min(1),
  MERCADO_PAGO_WEBHOOK_SECRET: z.string().min(1),
  // OAuth de homologação solicita explicitamente `test_token=true`.
  MERCADO_PAGO_TEST_MODE: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  // HMAC key para assinar o `state` do OAuth (tenant_id + nonce + expiração) — lib/security/oauth-state.ts.
  OAUTH_STATE_SECRET: z.string().min(16),
});

// Etapa 20.2.5: Billing (VEXO cobrando o LOJISTA pela assinatura) —
// schema separado de `serverSchema` e de `mercadoPagoServerSchema` pelo
// mesmo motivo exato do Mercado Pago acima: nenhum fluxo essencial
// (auth/cadastro/trial/onboarding/checkout da loja) pode quebrar só
// porque o Billing da VEXO ainda não está configurado neste ambiente.
// A credencial aqui é da CONTA DA VEXO no gateway de billing — nunca
// reaproveita nada de `mercadoPagoServerSchema` (aquilo é do lojista) nem
// de `payment_credentials_vault` (idem). Só lido por código que vai de
// fato chamar o gateway de billing (`lib/billing/registry.ts` e, em
// etapas futuras, o Route Handler do webhook do Asaas).
const billingServerSchema = z.object({
  ASAAS_API_KEY: z.string().min(1),
  ASAAS_API_URL: z.string().url(),
  // Etapa 20.2.8: token estático enviado pelo Asaas no header
  // `asaas-access-token` de toda chamada de webhook (mecanismo diferente
  // de assinatura HMAC — confirmado em docs.asaas.com/docs/webhooks-3: um
  // token configurado na criação do webhook, comparado literalmente,
  // nunca calculado). Só lido pelo Route Handler do webhook.
  ASAAS_WEBHOOK_TOKEN: z.string().min(1),
});

// D3.2-B: Melhor Envio OAuth (conexão de conta — arquitetura espelha a
// Etapa 11 do Mercado Pago). Schema separado pelo mesmo motivo exato de
// `mercadoPagoServerSchema`: nenhum fluxo essencial pode depender de uma
// integração de frete opcional que o tenant pode nem ter configurado.
// Só lido por código que vai de fato usar a integração
// (lib/shipping-connections/registry.ts, a Server Action que inicia a
// conexão, e o Route Handler de callback OAuth).
const melhorEnvioServerSchema = z.object({
  // Do app registrado no painel do Melhor Envio.
  MELHOR_ENVIO_CLIENT_ID: z.string().min(1),
  MELHOR_ENVIO_CLIENT_SECRET: z.string().min(1),
  // "true" (padrão, mais seguro) usa sandbox.melhorenvio.com.br; "false"
  // usa produção — ver lib/shipping-connections/melhorenvio.ts para o
  // disclaimer sobre a URL de produção não ter sido confirmada por
  // fetch direto da documentação neste ambiente.
  MELHOR_ENVIO_SANDBOX: z.string().optional(),
  // Mesma HMAC key do Mercado Pago (lib/security/oauth-state.ts é
  // genérico por design — um único secret assina o `state` de qualquer
  // fluxo OAuth do VEXO, nunca um por provedor).
  OAUTH_STATE_SECRET: z.string().min(16),
});

// Canais de venda — Mercado Livre (conexão OAuth da conta do lojista e
// importação de pedidos, somente leitura). Schema separado pelo mesmo
// motivo das demais integrações: nenhum fluxo essencial depende dele.
// Reutiliza OAUTH_STATE_SECRET; lib/sales-channels/oauth-state.ts deriva
// dele uma chave própria por canal, para que um `state` de outro fluxo
// nunca seja aceito no callback do Mercado Livre.
const mercadoLivreServerSchema = z.object({
  MERCADO_LIVRE_CLIENT_ID: z.string().min(1),
  MERCADO_LIVRE_CLIENT_SECRET: z.string().min(1),
  OAUTH_STATE_SECRET: z.string().min(16),
});

// Canais de venda — Shopee (aplicativo ISV "ERP System", Brasil): conexão
// OAuth, pedidos, catálogo e push, somente leitura. SHOPEE_ENVIRONMENT
// escolhe sandbox (padrão) ou production; production só depois do Go-Live.
// Reutiliza OAUTH_STATE_SECRET como o Mercado Livre (chave derivada por
// canal). TikTok Shop (app de parceiro, loja local do Brasil): conexão,
// pedidos, catálogo e webhook, somente leitura; mesma chave de state.
const shopeeServerSchema = z.object({
  SHOPEE_PARTNER_ID: z.string().regex(/^\d+$/),
  SHOPEE_PARTNER_KEY: z.string().min(1),
  SHOPEE_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
  OAUTH_STATE_SECRET: z.string().min(16),
});
const tiktokShopServerSchema = z.object({
  TIKTOK_SHOP_APP_KEY: z.string().min(1),
  TIKTOK_SHOP_APP_SECRET: z.string().min(1),
  TIKTOK_SHOP_SERVICE_ID: z.string().min(1),
  OAUTH_STATE_SECRET: z.string().min(16),
});

// D17.5.1: Vercel Domains API (binding de domínio customizado já
// verificado — D17.3/D17.4 — ao projeto Vercel). Schema separado pelo
// mesmo motivo exato do Mercado Pago/Melhor Envio/Billing acima: nenhum
// fluxo essencial (auth/cadastro/trial/onboarding/checkout/Host Routing)
// pode quebrar só porque esta integração opcional ainda não está
// configurada neste ambiente. `VERCEL_PROJECT_ID`/`VERCEL_TEAM_ID` nunca
// são resolvidos dinamicamente (por nome, por busca) — são sempre os
// valores fixos e já confirmados do projeto real (`vexo.ecommerce`/
// `vexo5`), lidos de env var em vez de hardcoded no código-fonte (que é
// público) pelo mesmo motivo de qualquer outro ID de configuração do
// projeto (nunca um segredo, mas também nunca hardcoded como constante de
// infraestrutura de produção).
const vercelServerSchema = z.object({
  VERCEL_API_TOKEN: z.string().min(1),
  VERCEL_PROJECT_ID: z.string().min(1),
  VERCEL_TEAM_ID: z.string().min(1),
});

// JON-13: e-mail transacional (Resend) — schema separado pelo mesmo motivo
// exato do Mercado Pago/Melhor Envio/Billing/Vercel acima: o checkout
// nunca pode falhar só porque o Resend ainda não está configurado neste
// ambiente (nem em dev, nem antes do domínio de e-mail estar verificado
// em produção). EMAIL_FROM é opcional de propósito — ainda não temos
// domínio verificado no Resend (decisão de marca pendente), então o
// remetente cai para o sandbox `onboarding@resend.dev` até isso mudar;
// nunca hardcoded fora daqui.
const emailServerSchema = z.object({
  RESEND_API_KEY: z.string().min(1),
  EMAIL_FROM: z.string().min(1).optional(),
});

// JON-15 — segredo do cron de reconciliação de pagamento (Vercel Cron).
// Schema separado pelo mesmo motivo de sempre: só o Route Handler do cron
// (app/api/cron/reconcile-payments/route.ts) precisa disto, nenhum fluxo
// essencial depende dele. Padrão oficial da Vercel para proteger um
// endpoint de cron: comparar o header Authorization: Bearer <segredo>
// contra esta env var — nunca IP allowlist (a Vercel não documenta um IP
// fixo de origem para cron jobs).
const cronServerSchema = z.object({
  CRON_SECRET: z.string().min(16),
});

export type PublicEnv = z.infer<typeof publicSchema>;
export type ServerEnv = z.infer<typeof serverSchema>;
export type MercadoPagoServerEnv = z.infer<typeof mercadoPagoServerSchema>;
export type BillingServerEnv = z.infer<typeof billingServerSchema>;
export type VercelServerEnv = z.infer<typeof vercelServerSchema>;
export interface MelhorEnvioServerEnv {
  MELHOR_ENVIO_CLIENT_ID: string;
  MELHOR_ENVIO_CLIENT_SECRET: string;
  /** Derivado de MELHOR_ENVIO_SANDBOX — `true` a menos que a var esteja literalmente "false". */
  MELHOR_ENVIO_SANDBOX: boolean;
  OAUTH_STATE_SECRET: string;
}
export type CronServerEnv = z.infer<typeof cronServerSchema>;
export type MercadoLivreServerEnv = z.infer<typeof mercadoLivreServerSchema>;
export type ShopeeServerEnv = z.infer<typeof shopeeServerSchema>;
export type TikTokShopServerEnv = z.infer<typeof tiktokShopServerSchema>;
export interface EmailServerEnv {
  RESEND_API_KEY: string;
  /** Derivado de EMAIL_FROM — nunca undefined no valor devolvido: cai para o sandbox do Resend quando a var não está setada. */
  EMAIL_FROM: string;
}

function readSchema<T>(
  schema: z.ZodType<T>,
  source: Record<string, string | undefined>,
  label: string,
): T {
  const result = schema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(
      `Invalid ${label} environment variables:\n${issues}\n\n` +
        "Check .env.local against .env.example.",
    );
  }
  return result.data;
}

let cachedPublicEnv: PublicEnv | undefined;
let cachedServerEnv: ServerEnv | undefined;
let cachedMercadoPagoEnv: MercadoPagoServerEnv | undefined;
let cachedBillingEnv: BillingServerEnv | undefined;
let cachedMelhorEnvioEnv: MelhorEnvioServerEnv | undefined;
let cachedVercelEnv: VercelServerEnv | undefined;
let cachedEmailEnv: EmailServerEnv | undefined;
let cachedCronEnv: CronServerEnv | undefined;

/**
 * Previews da Vercel herdam hoje as credenciais de produção (mesmo banco,
 * mesma service role). Um Preview que aponte para o projeto Supabase de
 * produção nunca recebe segredos de servidor: carrinho, checkout, pedidos,
 * convites, cadastro, pagamentos, e-mail e cron falham fechados, e só as
 * páginas públicas (chave publicável, sob RLS) continuam renderizando.
 * Homologação usa um projeto Supabase próprio, com variáveis de Preview
 * dedicadas (docs/runbooks/credentials-and-payments.md). O ref não é
 * segredo: identifica o projeto em URLs públicas.
 */
export const PRODUCTION_SUPABASE_REF = "vqbiurnfqkjkrenigxzv";

export function assertNotPreviewOnProductionData(env: Record<string, string | undefined> = process.env): void {
  if (env.VERCEL_ENV !== "preview") return;
  let host = "";
  try {
    host = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname;
  } catch {
    return;
  }
  if (host === `${PRODUCTION_SUPABASE_REF}.supabase.co`) {
    throw new Error(
      "Preview bloqueado para operações de servidor: este deployment aponta para o banco de produção. Configure o Supabase de homologação nas variáveis de Preview.",
    );
  }
}

/**
 * Server-only, apesar do nome: os VALORES são `NEXT_PUBLIC_*` (seguros de
 * expor), mas esta FUNÇÃO nunca pode ser chamada do browser. `readSchema`
 * recebe `process.env` inteiro e o Zod lê as chaves de dentro dele
 * dinamicamente — o Next.js só inlina `NEXT_PUBLIC_*` no bundle do client
 * quando a leitura é uma expressão literal (`process.env.NEXT_PUBLIC_X`
 * escrita direto no código-fonte), nunca via acesso dinâmico como este.
 * Um Client Component que chamasse isto via bundler sempre recebia
 * `undefined` pra tudo, e o Zod falhava com "Invalid public environment
 * variables" (JON-30, Sentry VEXO-2, causa raiz de o preview de logo em
 * /painel/aparencia quebrar — e de outros Client Components afetados do
 * mesmo jeito). Código que precisa de `NEXT_PUBLIC_*` no client lê
 * `process.env.NEXT_PUBLIC_X` por acesso literal, direto onde é usado
 * (ex.: lib/supabase/client.ts, features/settings/logo-storage.ts,
 * features/products/image-storage.ts) — nunca por aqui.
 */
export function getPublicEnv(): PublicEnv {
  if (typeof window !== "undefined") {
    throw new Error("getPublicEnv() must never be called from the browser.");
  }
  // Preview deployments have a unique hostname and should not need a
  // manually maintained NEXT_PUBLIC_SITE_URL for every branch. Vercel
  // exposes VERCEL_URL without a protocol during the build/runtime; keep
  // the explicit variable authoritative for production and local setups,
  // and only derive the HTTPS URL when it is absent.
  const source = {
    ...process.env,
    // Prefer the modern opaque key while preserving the legacy output
    // property so existing callers can migrate without a flag day. An
    // empty or whitespace-only modern variable counts as absent.
    NEXT_PUBLIC_SUPABASE_ANON_KEY: pickConfiguredKey(
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    ),
    NEXT_PUBLIC_SITE_URL:
      process.env.NEXT_PUBLIC_SITE_URL ??
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined),
  };
  cachedPublicEnv ??= readSchema(publicSchema, source, "public");
  return cachedPublicEnv;
}

/**
 * Server-only secrets required by the core flows (auth, tenant, trial,
 * onboarding, checkout's own Supabase access). Calling this from a Client
 * Component is a bug by construction: this module is never imported by
 * client code because nothing under `lib/supabase/client.ts` touches it
 * (see that file).
 *
 * Deliberately does NOT include the Mercado Pago variables — see
 * `getMercadoPagoEnv()` below for why they're validated separately.
 */
export function getServerEnv(): ServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getServerEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  cachedServerEnv ??= readSchema(
    serverSchema,
    {
      ...process.env,
      // Same zero-downtime normalization as the public key. The modern
      // secret is authoritative once configured; the legacy JWT remains
      // a temporary rollback path until it is disabled at Supabase.
      // Empty or whitespace-only values count as absent.
      SUPABASE_SERVICE_ROLE_KEY: pickConfiguredKey(
        process.env.SUPABASE_SECRET_KEY,
        process.env.SUPABASE_SERVICE_ROLE_KEY,
      ),
      // Linha vazia copiada de .env.example equivale a "não configurado".
      ORDER_ACCESS_SECRET: process.env.ORDER_ACCESS_SECRET || undefined,
    },
    "server",
  );
  return cachedServerEnv;
}

/**
 * Integração opcional sem variáveis neste ambiente. Classe própria para que
 * pontos de entrada públicos (webhooks) respondam "não configurado" (503)
 * sem tratar como falha do servidor, em vez de devolver 500 com stack a
 * qualquer requisição anônima. Continua falhando fechado: nada é
 * processado. A mensagem nunca inclui valores, só os nomes das variáveis.
 */
export class IntegrationNotConfiguredError extends Error {
  readonly integration: "mercadopago" | "billing" | "melhorenvio";

  constructor(integration: IntegrationNotConfiguredError["integration"], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "IntegrationNotConfiguredError";
    this.integration = integration;
  }
}

/**
 * Mercado Pago-only secrets — call this ONLY from code that is actually
 * about to use the Mercado Pago integration (gateway instantiation in
 * `lib/payments/registry.ts`, the OAuth connect Server Action, the OAuth
 * callback Route Handler, webhook verification). Never call this from
 * auth/signup/trial/onboarding or any other core flow: those must keep
 * working even when Mercado Pago hasn't been configured for this
 * environment yet (production incident: signup was 500ing because
 * `getServerEnv()` used to validate this list too, so a store with no
 * Mercado Pago credentials set couldn't even open /cadastro).
 *
 * Fails closed with an explicit, safe message (no secret values) telling
 * whoever triggered a real Mercado Pago action that the integration isn't
 * configured — it does not silently disable payment checks or accept a
 * partial/fake configuration.
 */
export function getMercadoPagoEnv(): MercadoPagoServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getMercadoPagoEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  if (!cachedMercadoPagoEnv) {
    try {
      cachedMercadoPagoEnv = readSchema(mercadoPagoServerSchema, process.env, "Mercado Pago");
    } catch (cause) {
      throw new IntegrationNotConfiguredError(
        "mercadopago",
        "A integração com o Mercado Pago não está configurada neste ambiente " +
          "(MERCADO_PAGO_CLIENT_ID/MERCADO_PAGO_CLIENT_SECRET/MERCADO_PAGO_WEBHOOK_SECRET/OAUTH_STATE_SECRET). " +
          "Configure essas variáveis antes de conectar ou processar pagamentos.",
        { cause },
      );
    }
  }
  return cachedMercadoPagoEnv;
}

/**
 * Segredos de Billing (Etapa 20.2.5) — chamar SOMENTE de código que vai
 * de fato acionar o gateway de billing (`lib/billing/registry.ts`, e em
 * etapas futuras a Server Action de assinatura e o Route Handler do
 * webhook do Asaas). Nunca de auth/cadastro/trial/onboarding ou de
 * qualquer fluxo de pagamento da loja (Mercado Pago) — mesmo cuidado de
 * `getMercadoPagoEnv()` acima, mesma classe de incidente evitada.
 */
export function getBillingEnv(): BillingServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getBillingEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  if (!cachedBillingEnv) {
    try {
      cachedBillingEnv = readSchema(billingServerSchema, process.env, "Billing");
    } catch (cause) {
      throw new IntegrationNotConfiguredError(
        "billing",
        "O Billing da Only Seller não está configurado neste ambiente (ASAAS_API_KEY/ASAAS_API_URL). " +
          "Configure essas variáveis antes de acionar qualquer operação de billing.",
        { cause },
      );
    }
  }
  return cachedBillingEnv;
}

/**
 * Melhor Envio-only secrets (D3.2-B) — call this ONLY from code that is
 * actually about to use the integration (gateway instantiation in
 * lib/shipping-connections/registry.ts, the OAuth connect Server Action,
 * the OAuth callback Route Handler). Never from auth/signup/trial/
 * onboarding/checkout or any other core flow: those must keep working
 * even when Melhor Envio hasn't been configured for this environment yet
 * (same class of incident as getMercadoPagoEnv() above).
 */
export function getMelhorEnvioEnv(): MelhorEnvioServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getMelhorEnvioEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  if (!cachedMelhorEnvioEnv) {
    try {
      const raw = readSchema(melhorEnvioServerSchema, process.env, "Melhor Envio");
      cachedMelhorEnvioEnv = {
        MELHOR_ENVIO_CLIENT_ID: raw.MELHOR_ENVIO_CLIENT_ID,
        MELHOR_ENVIO_CLIENT_SECRET: raw.MELHOR_ENVIO_CLIENT_SECRET,
        MELHOR_ENVIO_SANDBOX: raw.MELHOR_ENVIO_SANDBOX !== "false",
        OAUTH_STATE_SECRET: raw.OAUTH_STATE_SECRET,
      };
    } catch (cause) {
      throw new IntegrationNotConfiguredError(
        "melhorenvio",
        "A integração com o Melhor Envio não está configurada neste ambiente " +
          "(MELHOR_ENVIO_CLIENT_ID/MELHOR_ENVIO_CLIENT_SECRET/OAUTH_STATE_SECRET). " +
          "Configure essas variáveis antes de conectar uma conta do Melhor Envio.",
        { cause },
      );
    }
  }
  return cachedMelhorEnvioEnv;
}

/**
 * D17.5.1 — segredos da Vercel Domains API. Chamar SOMENTE de código que
 * vai de fato registrar/consultar um domínio na Vercel
 * (`lib/vercel/domains.ts` e as Server Actions que o usam) — nunca de
 * auth/cadastro/trial/onboarding, do Host Routing (`proxy.ts`, que nunca
 * chama a Vercel) ou de qualquer outro fluxo essencial, mesmo cuidado de
 * `getMercadoPagoEnv()`/`getMelhorEnvioEnv()` acima.
 *
 * O token nunca é logado, nunca é devolvido por nenhuma função pública
 * deste módulo (só o objeto validado, mantido inteiramente server-side
 * pelo chamador) e nunca aparece na mensagem de erro abaixo.
 */
export function getVercelEnv(): VercelServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getVercelEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  if (!cachedVercelEnv) {
    try {
      cachedVercelEnv = readSchema(vercelServerSchema, process.env, "Vercel");
    } catch (cause) {
      throw new Error(
        "A integração com a Vercel Domains API não está configurada neste ambiente " +
          "(VERCEL_API_TOKEN/VERCEL_PROJECT_ID/VERCEL_TEAM_ID). " +
          "Configure essas variáveis antes de registrar um domínio na Vercel.",
        { cause },
      );
    }
  }
  return cachedVercelEnv;
}

/**
 * JON-13 — segredos de e-mail transacional (Resend). Chamar SOMENTE de
 * código que vai de fato enviar um e-mail (`lib/email/send-order-
 * confirmation.ts`) — nunca de checkout/auth/cadastro/trial/onboarding
 * diretamente, mesmo cuidado de `getMercadoPagoEnv()` acima: o pedido já
 * foi criado e confirmado ao cliente quando este getter é chamado (dentro
 * de `after()`), então uma falha aqui nunca pode voltar a afetar a
 * resposta do checkout — só o próprio envio de e-mail é pulado.
 *
 * `EMAIL_FROM` ausente nunca é um erro (é o estado esperado até termos um
 * domínio verificado no Resend) — o valor devolvido cai para o sandbox
 * `onboarding@resend.dev` em vez de lançar.
 */
export function getEmailEnv(): EmailServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getEmailEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  if (!cachedEmailEnv) {
    try {
      const raw = readSchema(emailServerSchema, process.env, "Email");
      cachedEmailEnv = { RESEND_API_KEY: raw.RESEND_API_KEY, EMAIL_FROM: raw.EMAIL_FROM ?? "onboarding@resend.dev" };
    } catch (cause) {
      throw new Error(
        "A integração de e-mail (Resend) não está configurada neste ambiente (RESEND_API_KEY). " +
          "Configure essa variável antes de enviar e-mails transacionais.",
        { cause },
      );
    }
  }
  return cachedEmailEnv;
}

/**
 * JON-15 — segredo do endpoint de cron de reconciliação de pagamento.
 * Chamar SOMENTE de dentro de `app/api/cron/reconcile-payments/route.ts`,
 * pra comparar contra o header `Authorization` da requisição — mesmo
 * cuidado de todo `getXEnv()` acima: nunca de um fluxo essencial.
 */
export function getCronEnv(): CronServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getCronEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  if (!cachedCronEnv) {
    try {
      cachedCronEnv = readSchema(cronServerSchema, process.env, "Cron");
    } catch (cause) {
      throw new Error(
        "O cron de reconciliação de pagamento não está configurado neste ambiente (CRON_SECRET). " +
          "Configure essa variável antes de habilitar o cron na Vercel.",
        { cause },
      );
    }
  }
  return cachedCronEnv;
}

/**
 * Canais de venda — Mercado Livre. Lido só por código de servidor que vai
 * de fato usar a integração (Server Action de conexão, callback OAuth,
 * sincronização). Sem cache de módulo: a leitura é barata e a ausência
 * de configuração precisa ser refletida imediatamente na interface.
 */
export function getMercadoLivreEnv(): MercadoLivreServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getMercadoLivreEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  try {
    return readSchema(mercadoLivreServerSchema, process.env, "Mercado Livre");
  } catch (cause) {
    throw new Error(
      "A integração com o Mercado Livre não está configurada neste ambiente " +
        "(MERCADO_LIVRE_CLIENT_ID/MERCADO_LIVRE_CLIENT_SECRET/OAUTH_STATE_SECRET).",
      { cause },
    );
  }
}

/** Canais de venda — Shopee. Mesmas regras de leitura do Mercado Livre. */
export function getShopeeEnv(): ShopeeServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getShopeeEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  try {
    return readSchema(shopeeServerSchema, process.env, "Shopee");
  } catch (cause) {
    throw new Error(
      "A integração com a Shopee não está configurada neste ambiente (SHOPEE_PARTNER_ID/SHOPEE_PARTNER_KEY/OAUTH_STATE_SECRET).",
      { cause },
    );
  }
}

/** Canais de venda — TikTok Shop. Mesmas regras de leitura do Mercado Livre. */
export function getTikTokShopEnv(): TikTokShopServerEnv {
  if (typeof window !== "undefined") {
    throw new Error("getTikTokShopEnv() must never be called from the browser.");
  }
  assertNotPreviewOnProductionData();
  try {
    return readSchema(tiktokShopServerSchema, process.env, "TikTok Shop");
  } catch (cause) {
    throw new Error(
      "A integração com o TikTok Shop não está configurada neste ambiente (TIKTOK_SHOP_APP_KEY/TIKTOK_SHOP_APP_SECRET/TIKTOK_SHOP_SERVICE_ID/OAUTH_STATE_SECRET).",
      { cause },
    );
  }
}

/** Presença das variáveis de cada canal, sem expor nenhum valor. */
export function getSalesChannelConfiguration(source: Record<string, string | undefined> = process.env): {
  mercadolivre: boolean;
  shopee: boolean;
  tiktokshop: boolean;
} {
  return {
    mercadolivre: mercadoLivreServerSchema.safeParse(source).success,
    shopee: shopeeServerSchema.safeParse(source).success,
    tiktokshop: tiktokShopServerSchema.safeParse(source).success,
  };
}
