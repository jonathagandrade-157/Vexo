import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const VALID_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
  NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
  NEXT_PUBLIC_STOREFRONT_DOMAIN_SUFFIX: "vexo.local",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  TRIAL_HASH_SECRET: "a-trial-hash-secret-thats-long-enough",
  MERCADO_PAGO_CLIENT_ID: "test-mp-client-id",
  MERCADO_PAGO_CLIENT_SECRET: "test-mp-client-secret",
  MERCADO_PAGO_WEBHOOK_SECRET: "test-mp-webhook-secret",
  OAUTH_STATE_SECRET: "a-oauth-state-secret-thats-long-enough",
  MELHOR_ENVIO_CLIENT_ID: "test-me-client-id",
  MELHOR_ENVIO_CLIENT_SECRET: "test-me-client-secret",
  CRON_SECRET: "a-cron-secret-thats-long-enough",
};

describe("lib/env", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    for (const key of Object.keys(VALID_ENV)) {
      delete process.env[key];
    }
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.VERCEL_URL;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("parses valid public env vars", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getPublicEnv } = await import("@/lib/env");
    expect(getPublicEnv()).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: VALID_ENV.NEXT_PUBLIC_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      NEXT_PUBLIC_SITE_URL: VALID_ENV.NEXT_PUBLIC_SITE_URL,
      NEXT_PUBLIC_STOREFRONT_DOMAIN_SUFFIX:
        VALID_ENV.NEXT_PUBLIC_STOREFRONT_DOMAIN_SUFFIX,
    });
  });

  it("accepts the modern publishable key without the legacy anon key", async () => {
    Object.assign(process.env, VALID_ENV, {
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_modern",
    });
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    const { getPublicEnv } = await import("@/lib/env");

    expect(getPublicEnv().NEXT_PUBLIC_SUPABASE_ANON_KEY).toBe("sb_publishable_modern");
  });

  it("prefers the modern publishable key while the legacy key still exists", async () => {
    Object.assign(process.env, VALID_ENV, {
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_modern",
    });

    const { getPublicEnv } = await import("@/lib/env");

    expect(getPublicEnv().NEXT_PUBLIC_SUPABASE_ANON_KEY).toBe("sb_publishable_modern");
  });

  it("falls back to the legacy anon key when the modern publishable key is empty or blank", async () => {
    for (const blank of ["", "   ", "\n"]) {
      vi.resetModules();
      Object.assign(process.env, VALID_ENV, { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: blank });
      const { getPublicEnv } = await import("@/lib/env");
      expect(getPublicEnv().NEXT_PUBLIC_SUPABASE_ANON_KEY).toBe(VALID_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    }
  });

  it("uses the legacy anon key when the modern publishable key is absent", async () => {
    Object.assign(process.env, VALID_ENV);
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    const { getPublicEnv } = await import("@/lib/env");
    expect(getPublicEnv().NEXT_PUBLIC_SUPABASE_ANON_KEY).toBe(VALID_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  });

  it("fails closed when both public keys are blank", async () => {
    Object.assign(process.env, VALID_ENV, {
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: " ",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
    });
    const { getPublicEnv } = await import("@/lib/env");
    expect(() => getPublicEnv()).toThrow(/NEXT_PUBLIC_SUPABASE_ANON_KEY/);
  });

  it("throws with a readable message when a public var is missing", async () => {
    Object.assign(process.env, VALID_ENV);
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    const { getPublicEnv } = await import("@/lib/env");
    expect(() => getPublicEnv()).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
  });

  it("throws when a public var is not a valid URL", async () => {
    Object.assign(process.env, VALID_ENV, {
      NEXT_PUBLIC_SITE_URL: "not-a-url",
    });
    const { getPublicEnv } = await import("@/lib/env");
    expect(() => getPublicEnv()).toThrow();
  });

  it("derives the site URL from the Vercel preview hostname when the explicit URL is absent", async () => {
    Object.assign(process.env, VALID_ENV, {
      VERCEL_URL: "vexo-security-example.vercel.app",
    });
    delete process.env.NEXT_PUBLIC_SITE_URL;

    const { getPublicEnv } = await import("@/lib/env");

    expect(getPublicEnv().NEXT_PUBLIC_SITE_URL).toBe(
      "https://vexo-security-example.vercel.app",
    );
  });

  it("keeps an explicit site URL authoritative over the Vercel preview hostname", async () => {
    Object.assign(process.env, VALID_ENV, {
      VERCEL_URL: "vexo-security-example.vercel.app",
    });

    const { getPublicEnv } = await import("@/lib/env");

    expect(getPublicEnv().NEXT_PUBLIC_SITE_URL).toBe(VALID_ENV.NEXT_PUBLIC_SITE_URL);
  });

  it("refuses to read public env vars when called from the browser (JON-30 — regression: process.env dinâmico nunca é inlinado no bundle do client)", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getPublicEnv } = await import("@/lib/env");

    vi.stubGlobal("window", {});
    try {
      expect(() => getPublicEnv()).toThrow(/must never be called from the browser/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("parses valid server env vars — core only, no Mercado Pago fields", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getServerEnv } = await import("@/lib/env");
    expect(getServerEnv()).toEqual({
      SUPABASE_SERVICE_ROLE_KEY: VALID_ENV.SUPABASE_SERVICE_ROLE_KEY,
      TRIAL_HASH_SECRET: VALID_ENV.TRIAL_HASH_SECRET,
    });
  });

  it("accepts and prefers the modern server secret without the legacy service-role key", async () => {
    Object.assign(process.env, VALID_ENV, {
      SUPABASE_SECRET_KEY: "sb_secret_modern",
    });
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const { getServerEnv } = await import("@/lib/env");

    expect(getServerEnv().SUPABASE_SERVICE_ROLE_KEY).toBe("sb_secret_modern");
  });

  it("prefers the modern server secret while the legacy key still exists", async () => {
    Object.assign(process.env, VALID_ENV, {
      SUPABASE_SECRET_KEY: "sb_secret_modern",
    });

    const { getServerEnv } = await import("@/lib/env");

    expect(getServerEnv().SUPABASE_SERVICE_ROLE_KEY).toBe("sb_secret_modern");
  });

  it("falls back to the legacy service-role key when the modern secret is empty or blank", async () => {
    for (const blank of ["", "   ", "\t\n"]) {
      vi.resetModules();
      Object.assign(process.env, VALID_ENV, { SUPABASE_SECRET_KEY: blank });
      const { getServerEnv } = await import("@/lib/env");
      expect(getServerEnv().SUPABASE_SERVICE_ROLE_KEY).toBe(VALID_ENV.SUPABASE_SERVICE_ROLE_KEY);
    }
  });

  it("uses the legacy service-role key when the modern secret is absent", async () => {
    Object.assign(process.env, VALID_ENV);
    delete process.env.SUPABASE_SECRET_KEY;
    const { getServerEnv } = await import("@/lib/env");
    expect(getServerEnv().SUPABASE_SERVICE_ROLE_KEY).toBe(VALID_ENV.SUPABASE_SERVICE_ROLE_KEY);
  });

  it("fails closed without echoing values when both server keys are blank", async () => {
    Object.assign(process.env, VALID_ENV, { SUPABASE_SECRET_KEY: "  ", SUPABASE_SERVICE_ROLE_KEY: "" });
    const { getServerEnv } = await import("@/lib/env");
    expect(() => getServerEnv()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("getServerEnv() succeeds even when every Mercado Pago var is missing (production incident regression — auth/signup must never depend on payment credentials)", async () => {
    Object.assign(process.env, VALID_ENV);
    delete process.env.MERCADO_PAGO_CLIENT_ID;
    delete process.env.MERCADO_PAGO_CLIENT_SECRET;
    delete process.env.MERCADO_PAGO_WEBHOOK_SECRET;
    delete process.env.OAUTH_STATE_SECRET;

    const { getServerEnv } = await import("@/lib/env");
    expect(() => getServerEnv()).not.toThrow();
  });

  it("Preview apontando para o banco de produção nunca recebe segredos de servidor (fail closed)", async () => {
    Object.assign(process.env, VALID_ENV, { VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://vqbiurnfqkjkrenigxzv.supabase.co" });
    try {
      const env = await import("@/lib/env");
      expect(() => env.getServerEnv()).toThrow(/Preview bloqueado/);
      expect(() => env.getCronEnv()).toThrow(/Preview bloqueado/);
      expect(() => env.getEmailEnv()).toThrow(/Preview bloqueado/);
      expect(() => env.getMercadoPagoEnv()).toThrow(/Preview bloqueado/);
      // Páginas públicas continuam renderizando com a chave publicável, sob RLS.
      expect(env.getPublicEnv().NEXT_PUBLIC_SUPABASE_URL).toBe("https://vqbiurnfqkjkrenigxzv.supabase.co");
    } finally {
      delete process.env.VERCEL_ENV;
    }
  });

  it("Preview com projeto de homologação e Production com o banco real seguem normalmente", async () => {
    const { assertNotPreviewOnProductionData } = await import("@/lib/env");
    expect(() => assertNotPreviewOnProductionData({ VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://homologref123.supabase.co" })).not.toThrow();
    expect(() => assertNotPreviewOnProductionData({ VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://vqbiurnfqkjkrenigxzv.supabase.co" })).not.toThrow();
    expect(() => assertNotPreviewOnProductionData({ NEXT_PUBLIC_SUPABASE_URL: "https://vqbiurnfqkjkrenigxzv.supabase.co" })).not.toThrow();
    expect(() => assertNotPreviewOnProductionData({ VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://vqbiurnfqkjkrenigxzv.supabase.co.evil.example" })).not.toThrow();
  });

  it("refuses to read server env vars when called from the browser", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getServerEnv } = await import("@/lib/env");

    vi.stubGlobal("window", {});
    try {
      expect(() => getServerEnv()).toThrow(/must never be called from the browser/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("parses valid Mercado Pago env vars", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getMercadoPagoEnv } = await import("@/lib/env");
    expect(getMercadoPagoEnv()).toEqual({
      MERCADO_PAGO_CLIENT_ID: VALID_ENV.MERCADO_PAGO_CLIENT_ID,
      MERCADO_PAGO_CLIENT_SECRET: VALID_ENV.MERCADO_PAGO_CLIENT_SECRET,
      MERCADO_PAGO_WEBHOOK_SECRET: VALID_ENV.MERCADO_PAGO_WEBHOOK_SECRET,
      MERCADO_PAGO_TEST_MODE: false,
      OAUTH_STATE_SECRET: VALID_ENV.OAUTH_STATE_SECRET,
    });
  });

  it("enables Mercado Pago test-token mode only when explicitly configured", async () => {
    Object.assign(process.env, VALID_ENV, { MERCADO_PAGO_TEST_MODE: "true" });
    const { getMercadoPagoEnv } = await import("@/lib/env");
    expect(getMercadoPagoEnv().MERCADO_PAGO_TEST_MODE).toBe(true);
  });

  it("getMercadoPagoEnv() throws a clear, secret-free error when Mercado Pago vars are missing", async () => {
    Object.assign(process.env, VALID_ENV);
    delete process.env.MERCADO_PAGO_CLIENT_ID;
    delete process.env.MERCADO_PAGO_CLIENT_SECRET;
    delete process.env.MERCADO_PAGO_WEBHOOK_SECRET;
    delete process.env.OAUTH_STATE_SECRET;

    const { getMercadoPagoEnv } = await import("@/lib/env");
    let thrown: unknown;
    try {
      getMercadoPagoEnv();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toMatch(/Mercado Pago/);
    expect(message).toMatch(/não está configurada/);
    // Never leak any configured secret value into the error message.
    for (const value of Object.values(VALID_ENV)) {
      expect(message).not.toContain(value);
    }
  });

  it("refuses to read Mercado Pago env vars when called from the browser", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getMercadoPagoEnv } = await import("@/lib/env");

    vi.stubGlobal("window", {});
    try {
      expect(() => getMercadoPagoEnv()).toThrow(/must never be called from the browser/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("parses valid Melhor Envio env vars, defaulting MELHOR_ENVIO_SANDBOX to true when unset", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getMelhorEnvioEnv } = await import("@/lib/env");
    expect(getMelhorEnvioEnv()).toEqual({
      MELHOR_ENVIO_CLIENT_ID: VALID_ENV.MELHOR_ENVIO_CLIENT_ID,
      MELHOR_ENVIO_CLIENT_SECRET: VALID_ENV.MELHOR_ENVIO_CLIENT_SECRET,
      MELHOR_ENVIO_SANDBOX: true,
      OAUTH_STATE_SECRET: VALID_ENV.OAUTH_STATE_SECRET,
    });
  });

  it("getMelhorEnvioEnv() only treats the literal string 'false' as production", async () => {
    Object.assign(process.env, VALID_ENV, { MELHOR_ENVIO_SANDBOX: "false" });
    const { getMelhorEnvioEnv } = await import("@/lib/env");
    expect(getMelhorEnvioEnv().MELHOR_ENVIO_SANDBOX).toBe(false);
  });

  it("getMelhorEnvioEnv() throws a clear, secret-free error when Melhor Envio vars are missing", async () => {
    Object.assign(process.env, VALID_ENV);
    delete process.env.MELHOR_ENVIO_CLIENT_ID;
    delete process.env.MELHOR_ENVIO_CLIENT_SECRET;
    delete process.env.OAUTH_STATE_SECRET;

    const { getMelhorEnvioEnv } = await import("@/lib/env");
    let thrown: unknown;
    try {
      getMelhorEnvioEnv();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toMatch(/Melhor Envio/);
    expect(message).toMatch(/não está configurada/);
    for (const value of Object.values(VALID_ENV)) {
      expect(message).not.toContain(value);
    }
  });

  it("refuses to read Melhor Envio env vars when called from the browser", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getMelhorEnvioEnv } = await import("@/lib/env");

    vi.stubGlobal("window", {});
    try {
      expect(() => getMelhorEnvioEnv()).toThrow(/must never be called from the browser/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("getServerEnv() and getMercadoPagoEnv() succeed even when every Melhor Envio var is missing (integrations never depend on each other)", async () => {
    Object.assign(process.env, VALID_ENV);
    delete process.env.MELHOR_ENVIO_CLIENT_ID;
    delete process.env.MELHOR_ENVIO_CLIENT_SECRET;

    const { getServerEnv, getMercadoPagoEnv } = await import("@/lib/env");
    expect(() => getServerEnv()).not.toThrow();
    expect(() => getMercadoPagoEnv()).not.toThrow();
  });

  it("getMelhorEnvioEnv() succeeds even when every Mercado Pago var is missing", async () => {
    Object.assign(process.env, VALID_ENV);
    delete process.env.MERCADO_PAGO_CLIENT_ID;
    delete process.env.MERCADO_PAGO_CLIENT_SECRET;
    delete process.env.MERCADO_PAGO_WEBHOOK_SECRET;

    const { getMelhorEnvioEnv } = await import("@/lib/env");
    expect(() => getMelhorEnvioEnv()).not.toThrow();
  });

  it("parses a valid CRON_SECRET (JON-15)", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getCronEnv } = await import("@/lib/env");
    expect(getCronEnv()).toEqual({ CRON_SECRET: VALID_ENV.CRON_SECRET });
  });

  it("getCronEnv() throws a clear, secret-free error when CRON_SECRET is missing", async () => {
    Object.assign(process.env, VALID_ENV);
    delete process.env.CRON_SECRET;

    const { getCronEnv } = await import("@/lib/env");
    let thrown: unknown;
    try {
      getCronEnv();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toMatch(/CRON_SECRET/);
    expect(message).toMatch(/não está configurado/);
    for (const value of Object.values(VALID_ENV)) {
      expect(message).not.toContain(value);
    }
  });

  it("getCronEnv() throws when CRON_SECRET is shorter than 16 characters", async () => {
    Object.assign(process.env, VALID_ENV, { CRON_SECRET: "too-short" });
    const { getCronEnv } = await import("@/lib/env");
    expect(() => getCronEnv()).toThrow();
  });

  it("refuses to read the cron env var when called from the browser", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getCronEnv } = await import("@/lib/env");

    vi.stubGlobal("window", {});
    try {
      expect(() => getCronEnv()).toThrow(/must never be called from the browser/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("memoizes the parsed value across calls", async () => {
    Object.assign(process.env, VALID_ENV);
    const { getPublicEnv } = await import("@/lib/env");
    const first = getPublicEnv();
    process.env.NEXT_PUBLIC_SITE_URL = "https://changed.example.com";
    const second = getPublicEnv();
    expect(second).toBe(first);
  });
});
