import { describe, expect, it } from "vitest";

import { isRenderCookieWriteError, writeCookiesUnlessRendering } from "@/lib/supabase/cookie-writes";

const RENDER_ERROR = "Cookies can only be modified in a Server Action or Route Handler. Read more: https://nextjs.org/docs/app/api-reference/functions/cookies#options";

function store(behaviour: (name: string) => void = () => {}) {
  const written: Array<[string, string, unknown]> = [];
  return {
    written,
    set(name: string, value: string, options?: unknown) {
      behaviour(name);
      written.push([name, value, options]);
    },
  };
}

describe("setAll do cliente Supabase no servidor", () => {
  it("em Server Action / Route Handler grava todos os cookies, com as opções", () => {
    const s = store();
    writeCookiesUnlessRendering(s, [{ name: "a", value: "1", options: { path: "/" } }, { name: "b", value: "2" }]);
    expect(s.written).toEqual([["a", "1", { path: "/" }], ["b", "2", undefined]]);
  });

  it("durante a renderização (o Next lança) engole só esse erro e não derruba a página", () => {
    const s = store(() => {
      throw new Error(RENDER_ERROR);
    });
    expect(() => writeCookiesUnlessRendering(s, [{ name: "a", value: "1" }, { name: "b", value: "2" }])).not.toThrow();
  });

  it("qualquer outro erro continua subindo (nada de bug escondido)", () => {
    const s = store(() => {
      throw new Error("cookie inválido");
    });
    expect(() => writeCookiesUnlessRendering(s, [{ name: "a", value: "1" }])).toThrow("cookie inválido");
    const text = store(() => {
      throw "Cookies can only be modified in a Server Action or Route Handler";
    });
    expect(() => writeCookiesUnlessRendering(text, [{ name: "a", value: "1" }])).toThrow();
  });

  it("um erro de renderização num cookie não impede de tentar os seguintes", () => {
    const seen: string[] = [];
    const s = store((name) => {
      seen.push(name);
      if (name === "a") throw new Error(RENDER_ERROR);
    });
    writeCookiesUnlessRendering(s, [{ name: "a", value: "1" }, { name: "b", value: "2" }]);
    expect(seen).toEqual(["a", "b"]);
    expect(s.written.map(([n]) => n)).toEqual(["b"]);
  });

  it("reconhece a mensagem do Next e nada mais", () => {
    expect(isRenderCookieWriteError(new Error(RENDER_ERROR))).toBe(true);
    expect(isRenderCookieWriteError(new Error("outra coisa"))).toBe(false);
    expect(isRenderCookieWriteError(undefined)).toBe(false);
  });
});
