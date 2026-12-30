import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CHANNELS_INTRO, connectHint, stockSendState } from "@/features/sales-channels/channel-copy";

/**
 * JON-262 — a tela de canais só promete o que o código faz. O envio de saldo só acontece com a chave global
 * do servidor E a opção ligada na conexão (lib/sales-channels/stock-publish.ts); cada combinação tem o seu texto.
 */
describe("texto do envio de saldo por estado", () => {
  it("opção desligada com a chave do servidor liberada: diz que o saldo não é enviado e onde ligar", () => {
    const s = stockSendState({ optionEnabled: false, available: true });
    expect(s.key).toBe("off");
    expect(s.text).toContain("desligado");
    expect(s.text).toContain("o saldo do Only Seller não é enviado");
    expect(s.text).toContain("Para ligar");
  });

  it("opção ligada com a chave liberada: diz que atualiza a quantidade dos anúncios vinculados", () => {
    const s = stockSendState({ optionEnabled: true, available: true });
    expect(s.key).toBe("on");
    expect(s.text).toContain("ligado");
    expect(s.text).toContain("o Only Seller atualiza a quantidade dos anúncios vinculados");
    expect(s.text).not.toContain("não é enviado");
  });

  it("opção ligada, mas a chave do servidor desligada: não promete envio", () => {
    const s = stockSendState({ optionEnabled: true, available: false });
    expect(s.key).toBe("on_unavailable");
    expect(s.text).toContain("por enquanto o saldo do Only Seller não é enviado");
    expect(s.text).not.toContain("atualiza a quantidade");
  });

  it("opção desligada e chave do servidor desligada: indisponível, nada é enviado", () => {
    const s = stockSendState({ optionEnabled: false, available: false });
    expect(s.key).toBe("unavailable");
    expect(s.text).toContain("indisponível neste ambiente");
    expect(s.text).toContain("o saldo do Only Seller não é enviado");
  });

  it("os quatro estados têm texto e chave distintos", () => {
    const all = [true, false].flatMap((o) => [true, false].map((a) => stockSendState({ optionEnabled: o, available: a })));
    expect(new Set(all.map((s) => s.key)).size).toBe(4);
    expect(new Set(all.map((s) => s.text)).size).toBe(4);
  });
});

describe("o que a conexão lê e o que o lojista precisa fazer", () => {
  it("cabeçalho: lê pedidos e anúncios, envio de saldo começa desligado, sem a promessa antiga", () => {
    expect(CHANNELS_INTRO).toContain("lê pedidos e anúncios");
    expect(CHANNELS_INTRO).toContain("fica desligado até você ligar");
    expect(CHANNELS_INTRO).not.toMatch(/nada é enviado|só lê/i);
  });

  it("Mercado Livre lê pedidos; Shopee e TikTok Shop leem pedidos e anúncios, com os passos de cada um", () => {
    expect(connectHint("mercadolivre")).toContain("lê seus pedidos");
    expect(connectHint("mercadolivre")).toContain("sincronize");
    for (const channel of ["shopee", "tiktokshop"] as const) {
      const hint = connectHint(channel);
      expect(hint).toContain("lê pedidos e anúncios");
      expect(hint).toContain("leia os anúncios e vincule");
    }
  });

  it("todo canal avisa que o envio de saldo começa desligado", () => {
    for (const channel of ["mercadolivre", "shopee", "tiktokshop"] as const) {
      expect(connectHint(channel)).toContain("só é enviado");
      expect(connectHint(channel)).toContain("começa desligado");
    }
  });
});

describe("os textos antigos não existem mais na tela de canais", () => {
  const files = ["app/painel/canais/page.tsx", "components/painel/sales-channel-card.tsx", "features/sales-channels/channel-copy.ts"];
  const old = /nada é enviado a eles|só lê pedidos dos marketplaces|só lê seus pedidos: nenhum|só lê pedidos e (anúncios|produtos): nenhum|nenhum anúncio, preço ou estoque é alterado/i;
  it("git grep dos textos antigos sem resultado", () => {
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(old);
  });
});
