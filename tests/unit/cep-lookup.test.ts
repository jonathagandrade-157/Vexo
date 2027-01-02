import { afterEach, describe, expect, it, vi } from "vitest";
import { lookupCep } from "@/lib/address/cep-lookup";

describe("lookupCep", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("retorna null para CEP com formato inválido, sem chegar a chamar a API", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const result = await lookupCep("123");
    expect(result).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("normaliza o CEP formatado antes de chamar a API", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ cep: "01001000", state: "SP", city: "São Paulo", neighborhood: "Sé", street: "Praça da Sé" }),
    });
    vi.stubGlobal("fetch", fetchSpy);
    const result = await lookupCep("01001-000");
    expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining("01001000"), expect.anything());
    expect(result).toEqual({ street: "Praça da Sé", neighborhood: "Sé", city: "São Paulo", state: "SP", point: null });
  });

  it("retorna null quando a API responde com erro HTTP", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    const result = await lookupCep("00000000");
    expect(result).toBeNull();
  });

  it("retorna null quando a resposta não tem cidade/estado (CEP inexistente)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    const result = await lookupCep("99999999");
    expect(result).toBeNull();
  });

  it("retorna null (nunca lança) quando a chamada falha/dá timeout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.reject(new DOMException("aborted", "AbortError"))),
    );
    const result = await lookupCep("01001000");
    expect(result).toBeNull();
  });

  it("preenche street/neighborhood vazios quando a API não devolve esses campos", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ state: "RJ", city: "Rio de Janeiro" }) }));
    const result = await lookupCep("20000000");
    expect(result).toEqual({ street: "", neighborhood: "", city: "Rio de Janeiro", state: "RJ", point: null });
  });

  it("F-1d: traz a coordenada da cidade (texto da fonte vira número) e descarta a que vem fora do Brasil", async () => {
    const body = (lat: string, lng: string) => ({ ok: true, json: async () => ({ state: "SP", city: "Valinhos", location: { type: "Point", coordinates: { latitude: lat, longitude: lng } } }) });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(body("-22.97083", "-46.99583")));
    expect((await lookupCep("13270000"))?.point).toEqual({ lat: -22.97083, lng: -46.99583 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(body("38.72", "-9.14")));
    expect((await lookupCep("13270000"))?.point).toBeNull();
  });

  it("F-1d: a fonte sem coordenada ainda devolve a cidade (ponto nulo)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ state: "SP", city: "Valinhos", location: {} }) }));
    expect(await lookupCep("13270000")).toMatchObject({ city: "Valinhos", point: null });
  });

  it("F-1d: respeita o tempo limite pedido e nunca lança quando estoura", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", vi.fn().mockImplementation((_u: string, init: { signal: AbortSignal }) => new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))));
      const pending = lookupCep("13270000", { timeoutMs: 3_000 });
      await vi.advanceTimersByTimeAsync(2_999);
      let done = false;
      void pending.then(() => (done = true));
      await Promise.resolve();
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
