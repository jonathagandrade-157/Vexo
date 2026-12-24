import { describe, expect, it } from "vitest";

import { brasiliaDateISO } from "@/lib/date/brasilia";

/** A data de Brasília não depende do fuso de quem roda (servidor UTC no CI e na Vercel). */
describe("brasiliaDateISO", () => {
  it.each([
    ["2026-12-23T23:59:00Z", "2026-12-23"], // 20h59
    ["2026-12-24T00:01:00Z", "2026-12-23"], // 21h01: a data UTC já é 24
    ["2026-12-24T02:59:00Z", "2026-12-23"], // 23h59
    ["2026-12-24T03:00:00Z", "2026-12-24"], // meia-noite
    ["2027-01-01T01:00:00Z", "2026-12-31"], // virada de ano
  ])("%s → %s", (instant, expected) => {
    expect(brasiliaDateISO(new Date(instant))).toBe(expected);
  });
});
