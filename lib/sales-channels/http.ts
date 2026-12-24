import "server-only";

import { ChannelApiError, type ChannelApiErrorCode, type SalesChannel } from "./types";

export const USER_AGENT = "VEXO-SalesChannels/1.0";
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_ATTEMPTS = 3;

export interface ChannelRequest {
  channel: SalesChannel;
  /** Nome curto da operação, usado na mensagem de erro (nunca a URL com parâmetros). */
  operation: string;
  url: string;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  /** Classificação extra do corpo de erro (ex.: códigos OAuth do canal). */
  classifyError?: (status: number, body: unknown) => ChannelApiErrorCode | null;
  /** Injetável nos testes. */
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function classifyStatus(status: number): ChannelApiErrorCode {
  if (status === 429) return "RATE_LIMITED";
  if (status >= 500) return "SERVER_ERROR";
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 400) return "BAD_REQUEST";
  return "UNKNOWN";
}

/** Backoff exponencial com jitter (recomendação da documentação do Mercado Livre para 429). */
export function backoffDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = 500 * 2 ** (attempt - 1);
  return Math.round(base / 2 + random() * (base / 2));
}

/**
 * Faz uma chamada JSON a um marketplace com timeout, novas tentativas
 * para falhas transitórias (429, 5xx, timeout, rede) e erro classificado.
 * Nunca registra em log a URL, os cabeçalhos ou o corpo.
 */
export async function channelFetchJson<T = unknown>(request: ChannelRequest): Promise<{ status: number; data: T }> {
  const maxAttempts = request.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const sleep = request.sleep ?? defaultSleep;
  let lastError: ChannelApiError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await attemptOnce<T>(request);
    } catch (err) {
      if (!(err instanceof ChannelApiError)) throw err;
      lastError = err;
      if (!err.retryable || attempt === maxAttempts) throw err;
      await sleep(backoffDelayMs(attempt));
    }
  }
  throw lastError ?? new ChannelApiError({ channel: request.channel, status: null, code: "UNKNOWN", message: `${request.channel}: ${request.operation} failed` });
}

async function attemptOnce<T>(request: ChannelRequest): Promise<{ status: number; data: T }> {
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(request.url, {
      method: request.method ?? "GET",
      headers: { accept: "application/json", "user-agent": USER_AGENT, ...request.headers },
      body: request.body,
      signal: controller.signal,
      cache: "no-store",
    });
  } catch (err) {
    clearTimeout(timeoutId);
    const timedOut = err instanceof Error && err.name === "AbortError";
    throw new ChannelApiError({
      channel: request.channel,
      status: null,
      code: timedOut ? "TIMEOUT" : "NETWORK_ERROR",
      message: `${request.channel}: ${request.operation} ${timedOut ? `timed out after ${timeoutMs}ms` : "network error"}`,
    });
  }
  clearTimeout(timeoutId);

  const raw = await response.text();
  let data: unknown = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      throw new ChannelApiError({
        channel: request.channel,
        status: response.status,
        code: response.ok ? "INVALID_RESPONSE" : classifyStatus(response.status),
        message: `${request.channel}: ${request.operation} returned a non-JSON body (${response.status})`,
      });
    }
  }

  if (!response.ok) {
    const code = request.classifyError?.(response.status, data) ?? classifyStatus(response.status);
    throw new ChannelApiError({
      channel: request.channel,
      status: response.status,
      code,
      message: `${request.channel}: ${request.operation} failed (${response.status})`,
    });
  }

  return { status: response.status, data: data as T };
}
