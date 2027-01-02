import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

type Read = { data: unknown; error: { message: string; code?: string } | null } | "throw";
let read: Read = { data: null, error: null };
const upsert = vi.fn(async (_row: unknown, _options?: unknown) => ({ error: null as { code?: string; message: string } | null }));
const eqKey = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: (table: string) => {
      expect(table).toBe("platform_settings");
      return {
        select: () => ({
          eq: (column: string, key: string) => {
            eqKey(column, key);
            return { maybeSingle: async () => { if (read === "throw") throw new Error("rede"); return read; } };
          },
        }),
        upsert,
      };
    },
  }),
}));
let admin: { role: string } | null = { role: "MASTER" };
vi.mock("@/features/master/current-admin", () => ({ getCurrentPlatformAdmin: async () => admin }));

import { PLATFORM_ACCENT_KEYS, parseAccentChoice } from "@/features/theme/accent";
import { getPlatformDefaultAccent } from "@/features/theme/platform-accent";
import { setPlatformAccentAction } from "@/features/theme/platform-accent-actions";

describe("paleta padrão da plataforma: leitura que nunca quebra a tela", () => {
  beforeEach(() => { eqKey.mockClear(); });

  it("valor válido vale; a chave lida é a da área", async () => {
    read = { data: { value: "blue" }, error: null };
    await expect(getPlatformDefaultAccent("painel")).resolves.toBe("blue");
    expect(eqKey).toHaveBeenCalledWith("key", "default_accent_painel");
  });

  it.each([
    ["sem linha", { data: null, error: null } as Read],
    ["valor desconhecido", { data: { value: "roxo" }, error: null } as Read],
    ["valor 'store' (só existe por pessoa)", { data: { value: "store" }, error: null } as Read],
    ["tabela ainda não existe (antes da janela)", { data: null, error: { message: "relation does not exist", code: "PGRST205" } } as Read],
    ["exceção de rede", "throw" as Read],
  ])("%s: vermelho padrão", async (_name, result) => {
    read = result;
    await expect(getPlatformDefaultAccent("master")).resolves.toBe("red");
  });
});

describe("parseAccentChoice com a paleta padrão da plataforma", () => {
  const opts = { allowStore: true, storeColor: "#336699" };
  it("escolha válida da pessoa vence o padrão", () => {
    expect(parseAccentChoice("pink", { ...opts, fallback: "blue" })).toBe("pink");
    expect(parseAccentChoice("store", { ...opts, fallback: "blue" })).toBe("store");
  });
  it("ausente, inválido ou adulterado herda o padrão da plataforma", () => {
    for (const bad of [undefined, null, "", "roxo", "RED", "blue;x", "__proto__"]) expect(parseAccentChoice(bad, { ...opts, fallback: "green" })).toBe("green");
  });
  it("'store' sem cor válida (ou fora do painel) herda o padrão, e padrão inválido cai no vermelho", () => {
    expect(parseAccentChoice("store", { allowStore: true, storeColor: null, fallback: "green" })).toBe("green");
    expect(parseAccentChoice("store", { allowStore: false, storeColor: "#336699", fallback: "green" })).toBe("green");
    expect(parseAccentChoice("roxo", { allowStore: false, fallback: "roxo" as never })).toBe("red");
  });
  it("chaves da plataforma são fixas por área", () => {
    expect(PLATFORM_ACCENT_KEYS).toEqual({ painel: "default_accent_painel", master: "default_accent_master" });
  });
});

describe("setPlatformAccentAction: só o MASTER grava, e só valor da lista", () => {
  const form = (area: string, value: string) => { const f = new FormData(); f.set("area", area); f.set("value", value); return f; };
  beforeEach(() => { upsert.mockClear(); admin = { role: "MASTER" }; });

  it("MASTER grava a chave da área", async () => {
    await expect(setPlatformAccentAction({ status: "idle" }, form("painel", "blue"))).resolves.toMatchObject({ status: "success" });
    expect(upsert).toHaveBeenCalledWith({ key: "default_accent_painel", value: "blue" }, { onConflict: "key" });
  });
  it.each([["area desconhecida", "outro", "blue"], ["valor fora da lista", "painel", "roxo"], ["'store' não é paleta da plataforma", "painel", "store"]])("%s: recusa sem tocar no banco", async (_n, area, value) => {
    await expect(setPlatformAccentAction({ status: "idle" }, form(area, value))).resolves.toMatchObject({ status: "error" });
    expect(upsert).not.toHaveBeenCalled();
  });
  it("suporte e quem não é da equipe não gravam", async () => {
    admin = { role: "SUPPORT_AGENT" };
    await expect(setPlatformAccentAction({ status: "idle" }, form("master", "blue"))).resolves.toMatchObject({ status: "error", message: expect.stringContaining("MASTER") });
    admin = null;
    await expect(setPlatformAccentAction({ status: "idle" }, form("master", "blue"))).resolves.toMatchObject({ status: "error" });
    expect(upsert).not.toHaveBeenCalled();
  });
  it("tabela ausente (antes da janela): mensagem clara; outro erro: mensagem genérica", async () => {
    upsert.mockResolvedValueOnce({ error: { code: "PGRST205", message: "x" } });
    await expect(setPlatformAccentAction({ status: "idle" }, form("painel", "blue"))).resolves.toMatchObject({ status: "error", message: expect.stringContaining("janela") });
    upsert.mockResolvedValueOnce({ error: { code: "42501", message: "rls" } });
    await expect(setPlatformAccentAction({ status: "idle" }, form("painel", "blue"))).resolves.toMatchObject({ status: "error", message: expect.stringContaining("Tente novamente") });
  });
});
