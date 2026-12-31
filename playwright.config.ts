import { defineConfig, devices } from "@playwright/test";

const externalBaseUrl = process.env.E2E_BASE_URL;
const baseURL = externalBaseUrl ?? "http://127.0.0.1:3100";

// JON-274 B — quem escreve o teste precisa saber em que servidor ele roda: "development" (next dev, compila sob demanda e
// injeta o botão "Open Next.js Dev Tools") ou "production" (next start). Este arquivo sobe o servidor de desenvolvimento;
// um E2E_BASE_URL externo vale como produção, a não ser que quem o roda declare outro modo em E2E_SERVER_MODE.
process.env.E2E_SERVER_MODE ??= externalBaseUrl ? "production" : "development";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  timeout: 90_000,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    channel: process.env.E2E_BROWSER_CHANNEL === "chrome" ? "chrome" : undefined,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] } },
  ],
  webServer: externalBaseUrl
    ? undefined
    : {
        command: "npm run dev -- --hostname 127.0.0.1 --port 3100",
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          NEXT_PUBLIC_SUPABASE_URL: "https://placeholder.supabase.co",
          NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder-anon-key",
          NEXT_PUBLIC_SITE_URL: baseURL,
          NEXT_PUBLIC_STOREFRONT_DOMAIN_SUFFIX: "vexo.local",
          SUPABASE_SERVICE_ROLE_KEY: "placeholder-service-role-key",
          TRIAL_HASH_SECRET: "placeholder-trial-hash-secret-not-real",
        },
      },
});
