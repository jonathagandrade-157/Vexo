import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { buildCspReportOnly, sentryIngestOrigin } from "@/lib/security/csp";

const DSN = "https://publickey123@o4500000000000000.ingest.us.sentry.io/4500000000000001";

function directive(csp: string, name: string): string {
  return csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "";
}

describe("CSP report-only", () => {
  it("não envia upgrade-insecure-requests, ignorado nesse modo pelos navegadores", () => {
    expect(buildCspReportOnly({ NODE_ENV: "production" })).not.toContain("upgrade-insecure-requests");
  });

  it("next.config.ts usa a montagem testada aqui", () => {
    const source = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    expect(source).toContain('import { buildCspReportOnly } from "./lib/security/csp"');
    expect(source).not.toContain("const csp = `");
  });

  it("libera em connect-src só a origem exata de ingestão do Sentry, sem a chave do DSN", () => {
    const connect = directive(buildCspReportOnly({ NODE_ENV: "production", NEXT_PUBLIC_SENTRY_DSN: DSN }), "connect-src");
    expect(connect).toBe("connect-src 'self' https://*.supabase.co https://o4500000000000000.ingest.us.sentry.io");
    expect(connect).not.toContain("publickey123");
  });

  it("sem DSN, connect-src fica como antes", () => {
    expect(directive(buildCspReportOnly({ NODE_ENV: "production" }), "connect-src")).toBe("connect-src 'self' https://*.supabase.co");
  });

  it("recusa DSN inválido, sem HTTPS ou fora de sentry.io", () => {
    expect(sentryIngestOrigin(undefined)).toBeUndefined();
    expect(sentryIngestOrigin("   ")).toBeUndefined();
    expect(sentryIngestOrigin("not a url")).toBeUndefined();
    expect(sentryIngestOrigin("http://key@o1.ingest.sentry.io/1")).toBeUndefined();
    expect(sentryIngestOrigin("https://key@sentry.io.evil.example/1")).toBeUndefined();
    expect(sentryIngestOrigin("https://key@evilsentry.io/1")).toBeUndefined();
    expect(sentryIngestOrigin(` ${DSN} `)).toBe("https://o4500000000000000.ingest.us.sentry.io");
  });

  it("'unsafe-eval' só em desenvolvimento", () => {
    expect(directive(buildCspReportOnly({ NODE_ENV: "production" }), "script-src")).not.toContain("unsafe-eval");
    expect(directive(buildCspReportOnly({ NODE_ENV: "development" }), "script-src")).toContain("'unsafe-eval'");
  });

  it("o navegador desliga a sonda de eval do Zod antes de qualquer validação", () => {
    const source = readFileSync(join(process.cwd(), "instrumentation-client.ts"), "utf8");
    expect(source).toMatch(/z\.config\(\{ jitless: true \}\);[\s\S]*Sentry\.init\(/);
  });
});
