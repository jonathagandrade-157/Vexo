import { describe, expect, it, vi } from "vitest";

import { ConnectionUnavailableError, getValidAccessToken, type StoredCredentials, type TokenStore } from "@/lib/sales-channels/tokens";
import { ChannelApiError, type ChannelTokens } from "@/lib/sales-channels/types";

const NOW = Date.parse("2026-12-22T12:00:00.000Z");

/** Imita o lease do banco: só um chamador por vez consegue renovar. */
class FakeTokenStore implements TokenStore {
  credentials: StoredCredentials | null;
  locked = false;
  needsReconnection: string | null = null;
  constructor(credentials: StoredCredentials | null) {
    this.credentials = credentials;
  }
  async getCredentials() {
    return this.credentials ? { ...this.credentials } : null;
  }
  async acquireRefreshLease(_id: string, marginSeconds: number) {
    if (!this.credentials || this.needsReconnection) return { claimed: false as const, reason: "not_connected" as const };
    if (this.credentials.expiresAt && this.credentials.expiresAt.getTime() > NOW + marginSeconds * 1000) return { claimed: false as const, reason: "not_needed" as const };
    if (this.locked) return { claimed: false as const, reason: "already_refreshing" as const };
    this.locked = true;
    return { claimed: true as const, refreshToken: this.credentials.refreshToken };
  }
  async releaseRefreshLease() {
    this.locked = false;
  }
  async storeRefreshedTokens(_id: string, tokens: ChannelTokens) {
    if (this.needsReconnection) return false;
    this.credentials = { ...tokens };
    this.locked = false;
    return true;
  }
  async markNeedsReconnection(_id: string, code: string) {
    this.needsReconnection = code;
    this.credentials = null;
  }
}

function expiring(minutesLeft: number): StoredCredentials {
  return { accessToken: "old-access", refreshToken: "refresh-1", expiresAt: new Date(NOW + minutesLeft * 60_000), refreshExpiresAt: null };
}

const fresh: ChannelTokens = { accessToken: "new-access", refreshToken: "refresh-2", expiresAt: new Date(NOW + 6 * 3_600_000), refreshExpiresAt: null };

describe("getValidAccessToken", () => {
  it("token ainda válido: devolve sem renovar", async () => {
    const store = new FakeTokenStore(expiring(60));
    const refresh = vi.fn();
    await expect(getValidAccessToken("c", { store, refresh, now: () => NOW })).resolves.toBe("old-access");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("perto de expirar: renova com o lease e grava o novo par de tokens", async () => {
    const store = new FakeTokenStore(expiring(2));
    const refresh = vi.fn().mockResolvedValue(fresh);
    await expect(getValidAccessToken("c", { store, refresh, now: () => NOW })).resolves.toBe("new-access");
    expect(refresh).toHaveBeenCalledWith("refresh-1");
    expect(store.credentials?.refreshToken).toBe("refresh-2");
  });

  it("duas execuções simultâneas: o refresh_token de uso único é usado uma vez só", async () => {
    const store = new FakeTokenStore(expiring(2));
    let resolveRefresh: (t: ChannelTokens) => void = () => {};
    const refresh = vi.fn(() => new Promise<ChannelTokens>((r) => (resolveRefresh = r)));
    const sleep = vi.fn(async () => {
      resolveRefresh(fresh);
      await new Promise((r) => setTimeout(r, 0));
    });

    const [a, b] = await Promise.all([
      getValidAccessToken("c", { store, refresh, now: () => NOW, sleep }),
      getValidAccessToken("c", { store, refresh, now: () => NOW, sleep }),
    ]);

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(a).toBe("new-access");
    expect(b).toBe("new-access");
  });

  it("invalid_grant: marca a conexão para reconexão e não tenta de novo", async () => {
    const store = new FakeTokenStore(expiring(0));
    const refresh = vi.fn().mockRejectedValue(new ChannelApiError({ channel: "mercadolivre", status: 400, code: "INVALID_GRANT", message: "x" }));
    await expect(getValidAccessToken("c", { store, refresh, now: () => NOW })).rejects.toBeInstanceOf(ConnectionUnavailableError);
    expect(store.needsReconnection).toBe("invalid_grant");
  });

  it("falha transitória na renovação: não derruba a conexão e libera o lease", async () => {
    const store = new FakeTokenStore(expiring(3));
    const refresh = vi.fn().mockRejectedValue(new ChannelApiError({ channel: "mercadolivre", status: 503, code: "SERVER_ERROR", message: "x" }));
    // Ainda há 3 minutos de validade: segue com o token atual.
    await expect(getValidAccessToken("c", { store, refresh, now: () => NOW })).resolves.toBe("old-access");
    expect(store.needsReconnection).toBeNull();
    expect(store.locked).toBe(false);
  });

  it("sem credenciais (desconectado): erro not_connected", async () => {
    const store = new FakeTokenStore(null);
    await expect(getValidAccessToken("c", { store, refresh: vi.fn(), now: () => NOW })).rejects.toMatchObject({ code: "not_connected" });
  });
});
