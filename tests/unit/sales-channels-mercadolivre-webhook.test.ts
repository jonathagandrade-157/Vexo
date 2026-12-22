import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const afterCallbacks: Array<() => Promise<void> | void> = [];
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn((cb: () => Promise<void> | void) => {
    afterCallbacks.push(cb);
  }),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({
  getSalesChannelConfiguration: vi.fn(),
  getMercadoLivreEnv: vi.fn(() => ({ MERCADO_LIVRE_CLIENT_ID: "5503910054141466", MERCADO_LIVRE_CLIENT_SECRET: "x", OAUTH_STATE_SECRET: "y" })),
}));
vi.mock("@/lib/security/rate-limit", () => ({ checkRateLimit: vi.fn(), getClientIp: vi.fn(() => "203.0.113.9") }));
vi.mock("@/lib/sales-channels/repository", () => ({
  createSyncStore: vi.fn(),
  findActiveConnectionByAccount: vi.fn(),
  finishChannelPush: vi.fn(),
  listConnectionsToSync: vi.fn(),
  recordChannelPush: vi.fn(),
}));
vi.mock("@/lib/sales-channels/mercadolivre/adapter", () => ({ createMercadoLivreAdapter: vi.fn() }));
vi.mock("@/lib/sales-channels/mercadolivre/api", () => ({ getMercadoLivreMissedFeeds: vi.fn() }));
vi.mock("@/lib/sales-channels/mercadolivre/service", () => ({ mercadoLivreAccessTokenProvider: vi.fn(() => async () => "token-not-real") }));

import { POST } from "@/app/api/webhooks/mercadolivre/route";
import { getSalesChannelConfiguration } from "@/lib/env";
import { createMercadoLivreAdapter } from "@/lib/sales-channels/mercadolivre/adapter";
import { getMercadoLivreMissedFeeds } from "@/lib/sales-channels/mercadolivre/api";
import { parseMercadoLivreNotification } from "@/lib/sales-channels/mercadolivre/notifications";
import { handleMercadoLivreNotification, recoverMercadoLivreMissedFeeds } from "@/lib/sales-channels/mercadolivre/push";
import {
  createSyncStore,
  findActiveConnectionByAccount,
  finishChannelPush,
  listConnectionsToSync,
  recordChannelPush,
} from "@/lib/sales-channels/repository";
import { checkRateLimit } from "@/lib/security/rate-limit";

const APP_ID = "5503910054141466";
// Exemplo oficial (orders_v2) da página de notificações.
const OFFICIAL = {
  resource: "/orders/2195160686",
  user_id: 468424240,
  topic: "orders_v2",
  application_id: 5503910054141466,
  attempts: 1,
  sent: "2019-10-30T16:19:20.129Z",
  received: "2019-10-30T16:19:20.106Z",
};
const CONNECTION = { id: "conn-ml", tenant_id: "t-1", channel: "mercadolivre", status: "connected", external_account_id: "468424240" };

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new NextRequest("https://loja.example/api/webhooks/mercadolivre", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "content-type": "application/json", ...headers },
    }),
  );
}

const upsertOrder = vi.fn();
const fetchOrder = vi.fn();

beforeEach(() => {
  afterCallbacks.length = 0;
  vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: true, shopee: false, tiktokshop: false });
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true } as never);
  vi.mocked(findActiveConnectionByAccount).mockResolvedValue(CONNECTION as never);
  vi.mocked(recordChannelPush).mockResolvedValue(42);
  vi.mocked(createSyncStore).mockReturnValue({ upsertOrder } as never);
  vi.mocked(createMercadoLivreAdapter).mockReturnValue({ fetchOrder } as never);
  fetchOrder.mockResolvedValue({ externalOrderId: "2195160686" });
  upsertOrder.mockResolvedValue({ inserted: true });
});
afterEach(() => vi.clearAllMocks());

describe("parseMercadoLivreNotification", () => {
  it("lê o exemplo oficial de orders_v2", () => {
    expect(parseMercadoLivreNotification(JSON.stringify(OFFICIAL))).toEqual({
      dedupeKey: "/orders/2195160686|2019-10-30T16:19:20.129Z",
      topic: "orders_v2",
      userId: "468424240",
      applicationId: APP_ID,
      orderId: "2195160686",
    });
  });

  it("usa _id quando existe e aceita ids em texto", () => {
    const n = parseMercadoLivreNotification({ ...OFFICIAL, _id: "f9f08571", user_id: "468424240", application_id: APP_ID });
    expect(n?.dedupeKey).toBe("id:f9f08571");
    expect(n?.userId).toBe("468424240");
  });

  it("recusa formato fora do documentado", () => {
    expect(parseMercadoLivreNotification("{")).toBeNull();
    expect(parseMercadoLivreNotification([])).toBeNull();
    expect(parseMercadoLivreNotification({ ...OFFICIAL, resource: "/orders/abc" })).toBeNull();
    expect(parseMercadoLivreNotification({ ...OFFICIAL, resource: "/orders/1/../../users/me" })).toBeNull();
    expect(parseMercadoLivreNotification({ ...OFFICIAL, user_id: "1 or 1=1" })).toBeNull();
    expect(parseMercadoLivreNotification({ ...OFFICIAL, application_id: undefined })).toBeNull();
    expect(parseMercadoLivreNotification({ ...OFFICIAL, topic: "" })).toBeNull();
  });

  it("outro tópico passa sem pedido", () => {
    expect(parseMercadoLivreNotification({ ...OFFICIAL, topic: "items", resource: "/items/MLB1" })?.orderId).toBeNull();
  });
});

describe("POST /api/webhooks/mercadolivre", () => {
  it("responde 200 antes de tocar banco ou API e processa depois", async () => {
    const res = await post(OFFICIAL);
    expect(res.status).toBe(200);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(recordChannelPush).not.toHaveBeenCalled();
    expect(fetchOrder).not.toHaveBeenCalled();
    expect(afterCallbacks).toHaveLength(1);
    await afterCallbacks[0]!();
    expect(fetchOrder).toHaveBeenCalledWith("2195160686");
    expect(upsertOrder).toHaveBeenCalledWith("conn-ml", { externalOrderId: "2195160686" });
    expect(finishChannelPush).toHaveBeenCalledWith(42, "processed");
  });

  it("404 sem Mercado Livre configurado", async () => {
    vi.mocked(getSalesChannelConfiguration).mockReturnValue({ mercadolivre: false, shopee: false, tiktokshop: false });
    expect((await post(OFFICIAL)).status).toBe(404);
  });

  it("400 para corpo inválido, 413 para corpo grande, 403 para outro aplicativo", async () => {
    expect((await post("não é json")).status).toBe(400);
    expect((await post({ ...OFFICIAL, pad: "x".repeat(20_000) })).status).toBe(413);
    expect((await post({ ...OFFICIAL, application_id: 999 })).status).toBe(403);
    expect(afterCallbacks).toHaveLength(0);
  });

  it("outro tópico: 200 sem processar", async () => {
    expect((await post({ ...OFFICIAL, topic: "items", resource: "/items/MLB1" })).status).toBe(200);
    expect(afterCallbacks).toHaveLength(0);
  });

  it("limite por IP descarta depois da resposta", async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false } as never);
    expect((await post(OFFICIAL)).status).toBe(200);
    await afterCallbacks[0]!();
    expect(recordChannelPush).not.toHaveBeenCalled();
  });

  it("falha no processamento não vaza da resposta", async () => {
    vi.mocked(findActiveConnectionByAccount).mockRejectedValueOnce(new Error("db down"));
    expect((await post(OFFICIAL)).status).toBe(200);
    await expect(afterCallbacks[0]!()).resolves.toBeUndefined();
  });
});

describe("handleMercadoLivreNotification", () => {
  const notification = () => parseMercadoLivreNotification(OFFICIAL)!;

  it("conta não conectada: não grava registro nem lê a API", async () => {
    vi.mocked(findActiveConnectionByAccount).mockResolvedValueOnce(null);
    expect(await handleMercadoLivreNotification(notification())).toBe("no_connection");
    expect(recordChannelPush).not.toHaveBeenCalled();
    expect(fetchOrder).not.toHaveBeenCalled();
  });

  it("repetida e já concluída: não relê", async () => {
    vi.mocked(recordChannelPush).mockResolvedValueOnce(null);
    expect(await handleMercadoLivreNotification(notification())).toBe("duplicate");
    expect(fetchOrder).not.toHaveBeenCalled();
  });

  it("pedido que a conta não enxerga: ignorado, sem gravação", async () => {
    fetchOrder.mockResolvedValueOnce(null);
    expect(await handleMercadoLivreNotification(notification())).toBe("ignored");
    expect(upsertOrder).not.toHaveBeenCalled();
    expect(finishChannelPush).toHaveBeenCalledWith(42, "ignored");
  });

  it("erro de API deixa o registro aberto para nova tentativa", async () => {
    fetchOrder.mockRejectedValueOnce(new Error("timeout"));
    expect(await handleMercadoLivreNotification(notification())).toBe("failed");
    expect(finishChannelPush).not.toHaveBeenCalled();
  });

  it("limite por conta", async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false } as never);
    expect(await handleMercadoLivreNotification(notification())).toBe("rate_limited");
    expect(findActiveConnectionByAccount).not.toHaveBeenCalled();
  });

  it("aplicativo diferente é inválido", async () => {
    expect(await handleMercadoLivreNotification({ ...notification(), applicationId: "1" })).toBe("invalid");
  });
});

describe("recoverMercadoLivreMissedFeeds", () => {
  it("processa só pedidos, com deduplicação", async () => {
    vi.mocked(listConnectionsToSync).mockResolvedValue([CONNECTION] as never);
    vi.mocked(getMercadoLivreMissedFeeds).mockResolvedValue([
      { ...OFFICIAL, _id: "a1" },
      { _id: "m1", resource: "a35cf", user_id: 468424240, topic: "messages", application_id: 5503910054141466 },
      { ...OFFICIAL, _id: "a2", resource: "/orders/2195160687" },
      "lixo",
    ]);
    vi.mocked(recordChannelPush).mockResolvedValueOnce(1).mockResolvedValueOnce(null);
    expect(await recoverMercadoLivreMissedFeeds(Date.now() + 10_000)).toBe(1);
    expect(getMercadoLivreMissedFeeds).toHaveBeenCalledWith("token-not-real", APP_ID);
    expect(fetchOrder).toHaveBeenCalledTimes(1);
  });

  it("sem conta conectada não chama a API", async () => {
    vi.mocked(listConnectionsToSync).mockResolvedValue([]);
    expect(await recoverMercadoLivreMissedFeeds(Date.now() + 10_000)).toBe(0);
    expect(getMercadoLivreMissedFeeds).not.toHaveBeenCalled();
  });
});
