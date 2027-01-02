import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { brasiliaDateISO, brasiliaPeriodStartISO, formatBrasilia } from "@/lib/date/brasilia";

/**
 * JON-222 rev4b — o servidor roda em UTC. Datas para a pessoa saem
 * sempre em Brasília, e os períodos ("hoje", "últimos 7 dias") começam à
 * meia-noite de Brasília.
 */
const previousTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  process.env.TZ = previousTz;
});

describe("formatBrasilia com o processo em UTC", () => {
  const lateNight = "2026-12-25T01:30:00Z"; // 22:30 de 24/12 em Brasília

  it("o processo está mesmo em UTC (senão o teste não prova nada)", () => {
    expect(new Date(lateNight).getTimezoneOffset()).toBe(0);
    expect(new Date(lateNight).getUTCDate()).toBe(25);
  });

  it("2026-12-25T01:30:00Z sai 24/12/2026 às 22:30", () => {
    expect(formatBrasilia(lateNight)).toBe("24/12/2026 às 22:30");
    expect(formatBrasilia(lateNight, "dateTimeSeconds")).toBe("24/12/2026 às 22:30:00");
    expect(formatBrasilia(lateNight, "date")).toBe("24/12/2026");
    expect(formatBrasilia(lateNight, "dateLong")).toBe("24 de dezembro de 2026");
    expect(formatBrasilia(lateNight, "time")).toBe("22:30");
    expect(brasiliaDateISO(new Date(lateNight))).toBe("2026-12-24");
  });

  it("data pura (AAAA-MM-DD) nunca muda de dia", () => {
    expect(formatBrasilia("2026-12-25", "date")).toBe("25/12/2026");
    expect(formatBrasilia("2026-01-01", "date")).toBe("01/01/2026");
    expect(formatBrasilia("2026-12-31", "dateLong")).toBe("31 de dezembro de 2026");
  });

  it("valor inválido vira travessão, nunca 'Invalid Date'", () => {
    expect(formatBrasilia("não é data")).toBe("—");
  });
});

describe("início dos períodos em Brasília", () => {
  const lateNight = new Date("2026-12-25T01:30:00Z");

  it("às 22:30 de 24/12, 'hoje' começa em 24/12 00:00 de Brasília (03:00 UTC), não em 25/12", () => {
    expect(brasiliaPeriodStartISO(1, lateNight)).toBe("2026-12-24T03:00:00.000Z");
  });

  it("'últimos 7 dias' = hoje e os 6 anteriores (mesma janela do sales_summary); 30 dias idem", () => {
    expect(brasiliaPeriodStartISO(7, lateNight)).toBe("2026-12-18T03:00:00.000Z");
    expect(brasiliaPeriodStartISO(30, lateNight)).toBe("2026-11-25T03:00:00.000Z");
  });

  it("logo depois da meia-noite de Brasília, 'hoje' já é o novo dia", () => {
    expect(brasiliaPeriodStartISO(1, new Date("2026-12-25T03:00:01Z"))).toBe("2026-12-25T03:00:00.000Z");
  });

  it("virada de mês", () => {
    expect(brasiliaPeriodStartISO(7, new Date("2027-01-02T12:00:00Z"))).toBe("2026-12-27T03:00:00.000Z");
  });
});

describe("guarda: nenhuma data formatada fora de lib/date/brasilia.ts", () => {
  const ROOTS = ["app", "components", "features", "lib"];
  const ALLOWED = new Set([join("lib", "date", "brasilia.ts")]);

  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });
  }

  /** Argumentos de cada `.toLocaleString(` (até o parêntese que fecha). */
  function toLocaleStringCalls(text: string): string[] {
    const calls: string[] = [];
    let from = 0;
    for (;;) {
      const at = text.indexOf(".toLocaleString(", from);
      if (at < 0) return calls;
      let depth = 0;
      let end = at + ".toLocaleString".length;
      for (; end < text.length; end += 1) {
        if (text[end] === "(") depth += 1;
        if (text[end] === ")" && --depth === 0) break;
      }
      calls.push(text.slice(at, end + 1));
      from = end;
    }
  }

  const files = ROOTS.flatMap(sources).filter((f) => !ALLOWED.has(f));

  it("toLocaleDateString, toLocaleTimeString e Intl.DateTimeFormat só no formatador único", () => {
    const offenders = files.filter((f) => /\.toLocale(Date|Time)String\(|Intl\.DateTimeFormat\(/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("toLocaleString só para dinheiro e números (com moeda ou casas decimais), nunca para data", () => {
    const offenders = files.flatMap((f) =>
      toLocaleStringCalls(readFileSync(f, "utf8"))
        .filter((call) => !/style:\s*"currency"|FractionDigits/.test(call))
        .map((call) => `${f}: ${call}`),
    );
    expect(offenders).toEqual([]);
  });

  it("períodos das listas usam a meia-noite de Brasília", () => {
    for (const f of ["features/orders/data.ts", "features/history/data.ts", "features/master/audit-data.ts"]) {
      const text = readFileSync(f, "utf8");
      expect(text, f).toContain("brasiliaPeriodStartISO(");
      expect(text, f).not.toMatch(/setHours\(0, 0, 0, 0\)/);
    }
  });
});
