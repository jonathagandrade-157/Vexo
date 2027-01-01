import { describe, expect, it } from "vitest";

import { isSameOriginRequest } from "@/lib/security/same-origin";

const h = (init: Record<string, string>) => new Headers(init);

describe("isSameOriginRequest", () => {
  it("aceita a própria origem (host ou x-forwarded-host)", () => {
    expect(isSameOriginRequest(h({ origin: "https://loja.exemplo", host: "loja.exemplo" }))).toBe(true);
    expect(isSameOriginRequest(h({ origin: "https://loja.exemplo", host: "interno:3000", "x-forwarded-host": "loja.exemplo" }))).toBe(true);
  });
  it("recusa outra origem, sem Origin, origem inválida e host ausente", () => {
    expect(isSameOriginRequest(h({ origin: "https://mal.exemplo", host: "loja.exemplo" }))).toBe(false);
    expect(isSameOriginRequest(h({ host: "loja.exemplo" }))).toBe(false);
    expect(isSameOriginRequest(h({ origin: "não é url", host: "loja.exemplo" }))).toBe(false);
    expect(isSameOriginRequest(h({ origin: "https://loja.exemplo" }))).toBe(false);
    expect(isSameOriginRequest(h({ origin: "https://loja.exemplo.mal.exemplo", host: "loja.exemplo" }))).toBe(false);
  });
});
