import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import type {
  CreatePaymentInput,
  CreatePaymentResult,
  NormalizedPaymentStatus,
  OAuthTokens,
  PaymentDetails,
  PaymentGateway,
  WebhookEvent,
} from "./gateway";
import { PaymentConflictError } from "./gateway";

/**
 * Implementação real para Mercado Pago (arquitetura Etapa 11 §2/§11) —
 * chamadas HTTP reais aos endpoints documentados publicamente pelo
 * Mercado Pago. IMPORTANTE (ver relatório final): não validado contra o
 * sandbox/produção real do Mercado Pago neste ambiente (sem
 * credenciais) — implementado com o cuidado possível a partir da
 * documentação pública, mas o formato exato de cada endpoint/header
 * (em especial a assinatura de webhook) deve ser reconferido contra a
 * documentação oficial atual antes de produção.
 */

const API_BASE = "https://api.mercadopago.com";
const AUTH_BASE = "https://auth.mercadopago.com";

// D9.1 — mesmo padrão de lib/billing/asaas.ts (AbortController + timeout
// fixo): nenhuma das 4 chamadas HTTP deste gateway tinha proteção contra
// o Mercado Pago ficar lento/indisponível, o que prenderia uma Server
// Action/callback/webhook até o limite da função serverless. 10s é o
// mesmo valor já usado no cliente do Asaas.
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Nunca inclui headers/body na mensagem de erro (só a URL, que aqui nunca
 * carrega token/segredo — client_id/access_token sempre vão em header ou
 * body, nunca na URL) — mesmo cuidado de `extractErrorDescription` em
 * lib/billing/asaas.ts: a mensagem de erro só descreve a falha de rede/
 * timeout em si, nunca ecoa nada da requisição.
 */
async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`mercadopago: request to ${url} timed out after ${DEFAULT_TIMEOUT_MS}ms`);
    }
    throw new Error(`mercadopago: network error calling ${url}`);
  } finally {
    clearTimeout(timeoutId);
  }
}

function mapStatus(mpStatus: string): NormalizedPaymentStatus {
  switch (mpStatus) {
    case "approved":
      return "APPROVED";
    case "rejected":
      return "REJECTED";
    case "cancelled":
      return "CANCELLED";
    case "refunded":
    case "charged_back":
      return "REFUNDED";
    default:
      // pending, in_process, authorized, in_mediation, etc.
      return "PENDING";
  }
}

export function createMercadoPagoGateway(
  clientId: string,
  clientSecret: string,
  webhookSecret: string,
  testMode = false,
): PaymentGateway {
  return {
    provider: "mercadopago",

    getAuthorizeUrl(state, redirectUri, codeChallenge) {
      const url = new URL(`${AUTH_BASE}/authorization`);
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("platform_id", "mp");
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      if (codeChallenge) {
        url.searchParams.set("code_challenge", codeChallenge);
        url.searchParams.set("code_challenge_method", "S256");
      }
      return url.toString();
    },

    async exchangeCodeForTokens(code, redirectUri, codeVerifier) {
      const response = await fetchWithTimeout(`${API_BASE}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
          test_token: testMode,
        }),
      });
      if (!response.ok) {
        throw new Error(`mercadopago: token exchange failed (${response.status})`);
      }
      const data = (await response.json()) as {
        access_token: string;
        refresh_token?: string;
        user_id: number | string;
        expires_in?: number;
        live_mode?: boolean;
      };
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? null,
        providerAccountId: String(data.user_id),
        liveMode: typeof data.live_mode === "boolean" ? data.live_mode : null,
        expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
      };
    },

    async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
      const response = await fetchWithTimeout(`${API_BASE}/checkout/preferences`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${input.accessToken}`,
          "x-idempotency-key": input.idempotencyKey,
        },
        body: JSON.stringify({
          items: [
            {
              title: `Pedido ${input.orderNumber}`,
              quantity: 1,
              unit_price: input.amount,
              currency_id: "BRL",
            },
          ],
          payer: { email: input.customerEmail },
          external_reference: input.orderId,
          back_urls: { success: input.backUrl, pending: input.backUrl, failure: input.backUrl },
          auto_return: "approved",
          notification_url: input.notificationUrl,
        }),
      });
      if (response.status === 409) throw new PaymentConflictError();
      if (!response.ok) {
        throw new Error(`mercadopago: create preference failed (${response.status})`);
      }
      const data = (await response.json()) as { id: string; init_point: string };
      return { externalId: data.id, checkoutUrl: data.init_point };
    },

    async getCheckoutUrl(accessToken, externalId, expectedReference) {
      const response = await fetchWithTimeout(`${API_BASE}/checkout/preferences/${encodeURIComponent(externalId)}`, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      // 404 (não existe) ou 400 (id que não é de preference, ex.: linha antiga com id de pagamento).
      if (response.status === 404 || response.status === 400) return null;
      if (!response.ok) {
        throw new Error(`mercadopago: get preference failed (${response.status})`);
      }
      const data = (await response.json()) as { init_point?: string; external_reference?: string | null };
      if (data.external_reference !== expectedReference || !data.init_point) return null;
      return data.init_point;
    },

    async getPayment(accessToken, externalId) {
      const response = await fetchWithTimeout(`${API_BASE}/v1/payments/${encodeURIComponent(externalId)}`, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) {
        throw new Error(`mercadopago: get payment failed (${response.status})`);
      }
      const data = (await response.json()) as {
        id: number | string;
        status: string;
        transaction_amount: number;
        payment_method_id: string | null;
        external_reference: string | null;
        currency_id?: string;
        collector_id?: number | string;
      };
      return {
        externalId: String(data.id),
        status: mapStatus(data.status),
        amount: data.transaction_amount,
        method: data.payment_method_id,
        externalReference: data.external_reference,
        currency: data.currency_id ?? null,
        providerAccountId: data.collector_id !== undefined ? String(data.collector_id) : null,
      };
    },

    async listPaymentStatuses(accessToken, externalReference) {
      const url = new URL(`${API_BASE}/v1/payments/search`);
      url.searchParams.set("external_reference", externalReference);
      url.searchParams.set("sort", "date_created");
      url.searchParams.set("criteria", "desc");
      const response = await fetchWithTimeout(url.toString(), {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) {
        throw new Error(`mercadopago: search payment failed (${response.status})`);
      }
      const data = (await response.json()) as { results: Array<{ status: string; external_reference: string | null }> };
      return data.results.filter((r) => r.external_reference === externalReference).map((r) => mapStatus(r.status));
    },

    async searchPaymentByExternalReference(accessToken, externalReference) {
      const url = new URL(`${API_BASE}/v1/payments/search`);
      url.searchParams.set("external_reference", externalReference);
      // Mais recente primeiro — um pedido pode ter mais de uma tentativa de
      // pagamento (ex.: cliente abandonou a primeira preference e reabriu o
      // checkout); entre tentativas sem nenhuma aprovada, a mais nova é a
      // que importa.
      url.searchParams.set("sort", "date_created");
      url.searchParams.set("criteria", "desc");

      const response = await fetchWithTimeout(url.toString(), {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) {
        throw new Error(`mercadopago: search payment failed (${response.status})`);
      }
      const data = (await response.json()) as {
        results: Array<{
          id: number | string;
          status: string;
          transaction_amount: number;
          payment_method_id: string | null;
          external_reference: string | null;
          currency_id?: string;
          collector_id?: number | string;
        }>;
      };
      // JON-15 — se existir MAIS DE UMA tentativa de pagamento para o mesmo
      // pedido, uma aprovada sempre vence, mesmo que não seja a mais recente
      // (ex.: cliente pagou com sucesso numa tentativa mais antiga e tentou
      // pagar de novo depois, gerando uma tentativa mais nova rejeitada —
      // "mais recente" sozinho escolheria a rejeitada e mascararia o
      // pagamento real). Só cai para "a mais recente por date_created"
      // (results[0], já ordenado desc acima) quando nenhuma é aprovada.
      const result = data.results?.find((r) => mapStatus(r.status) === "APPROVED") ?? data.results?.[0];
      if (!result) return null;

      return {
        externalId: String(result.id),
        status: mapStatus(result.status),
        amount: result.transaction_amount,
        method: result.payment_method_id,
        externalReference: result.external_reference,
        currency: result.currency_id ?? null,
        providerAccountId: result.collector_id !== undefined ? String(result.collector_id) : null,
      };
    },

    verifyWebhookSignature(headers, rawBody, notificationDataId) {
      const signatureHeader = headers.get("x-signature");
      const requestId = headers.get("x-request-id");
      if (!signatureHeader || !requestId) return false;

      const parts = Object.fromEntries(
        signatureHeader.split(",").map((part) => {
          const [key, value] = part.split("=").map((s) => s.trim());
          return [key, value] as [string, string];
        }),
      );
      const ts = parts.ts;
      const v1 = parts.v1;
      if (!ts || !v1) return false;

      let dataId = notificationDataId?.toLowerCase() ?? "";
      if (!dataId) {
        try {
          const parsed = JSON.parse(rawBody) as { data?: { id?: string | number } };
          dataId = String(parsed.data?.id ?? "").toLowerCase();
        } catch {
          return false;
        }
      }
      if (!dataId) return false;

      const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
      const expected = createHmac("sha256", webhookSecret).update(manifest).digest("hex");

      const expectedBuf = Buffer.from(expected);
      const receivedBuf = Buffer.from(v1);
      return expectedBuf.length === receivedBuf.length && timingSafeEqual(expectedBuf, receivedBuf);
    },

    parseWebhookEvent(headers, payload): WebhookEvent | null {
      if (typeof payload !== "object" || payload === null) return null;
      const body = payload as { id?: string | number; user_id?: string | number; data?: { id?: string | number } };
      const eventId = body.id !== undefined ? String(body.id) : headers.get("x-request-id");
      const paymentExternalId = body.data?.id !== undefined ? String(body.data.id) : null;
      const providerAccountId = body.user_id !== undefined ? String(body.user_id) : null;
      if (!eventId || !paymentExternalId || !providerAccountId) return null;
      return {
        eventId,
        providerAccountId,
        paymentExternalId,
      };
    },

    async refundPayment(accessToken, externalId) {
      const response = await fetchWithTimeout(`${API_BASE}/v1/payments/${encodeURIComponent(externalId)}/refunds`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) {
        throw new Error(`mercadopago: refund failed (${response.status})`);
      }
    },
  };
}
