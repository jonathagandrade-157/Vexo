/**
 * JON-222 etapa 6 — estado de cada canal no card de produto, ação principal
 * e texto do resultado em lote (incluindo falha parcial).
 */
import { describe, expect, it } from "vitest";

import {
  channelStatusFor,
  describeBatchResult,
  primaryActionFor,
  type ChannelConnectionInfo,
  type ChannelLinkRow,
} from "@/features/products/catalog-cards-logic";

const P = "produto-1";

function row(overrides: Partial<ChannelLinkRow> = {}): ChannelLinkRow {
  return {
    productId: P,
    publishStatus: "confirmed",
    lastErrorCode: null,
    vexoQuantity: 5,
    channelQuantity: 5,
    confirmedQuantity: 5,
    divergent: false,
    ...overrides,
  };
}

function conn(overrides: Partial<ChannelConnectionInfo> = {}): ChannelConnectionInfo {
  return { id: "conn-shopee", channel: "shopee", status: "connected", publishEnabled: true, rows: [row()], truncated: false, ...overrides };
}

describe("channelStatusFor", () => {
  it("em dia mostra o saldo confirmado no canal", () => {
    const s = channelStatusFor(P, conn());
    expect(s).toMatchObject({ state: "synced", label: "Em dia", detail: "Canal com 5", attention: false, links: 1, channelLabel: "Shopee" });
  });

  it("sem permissão para ver canais: estado real, não 'em dia'", () => {
    expect(channelStatusFor(P, conn({ rows: null }))).toMatchObject({ state: "no_access", label: "Sem acesso", attention: false });
  });

  it("produto sem anúncio no canal; com a lista cortada em 200, diz 'Não verificado' em vez de 'Sem anúncio'", () => {
    expect(channelStatusFor("outro", conn())).toMatchObject({ state: "not_linked", label: "Sem anúncio", detail: null });
    const cut = channelStatusFor("outro", conn({ truncated: true }));
    expect(cut).toMatchObject({ state: "not_verified", label: "Não verificado", attention: false });
    expect(cut.detail).toMatch(/incompleta/);
    // Produto que está na lista cortada continua com o estado real.
    expect(channelStatusFor(P, conn({ truncated: true }))).toMatchObject({ state: "synced" });
  });

  it("canal que pede reautorização vira pendência", () => {
    expect(channelStatusFor(P, conn({ status: "needs_reconnection" }))).toMatchObject({ state: "reconnect", attention: true });
  });

  it("saldo nunca lido do canal: 'não informado', sem supor que está em dia", () => {
    const s = channelStatusFor(P, conn({ rows: [row({ channelQuantity: null, confirmedQuantity: null })] }));
    expect(s).toMatchObject({ state: "unknown", label: "Saldo não informado", attention: false });
  });

  it("envio desligado é diferente de em dia", () => {
    expect(channelStatusFor(P, conn({ publishEnabled: false }))).toMatchObject({ state: "publish_off", attention: false });
  });

  it("divergência mostra os dois saldos", () => {
    const s = channelStatusFor(P, conn({ rows: [row({ divergent: true, vexoQuantity: 3, channelQuantity: 7 })] }));
    expect(s).toMatchObject({ state: "divergent", attention: true, detail: "Only Seller 3 · canal 7" });
  });

  it("vários anúncios do mesmo produto: vale o mais grave (recusado > falhou > divergente > enviando)", () => {
    const rows = [row({ publishStatus: "sending" }), row({ divergent: true }), row({ publishStatus: "failed", lastErrorCode: "timeout" }), row({ publishStatus: "blocked", lastErrorCode: "zero_not_supported" })];
    expect(channelStatusFor(P, conn({ rows })).state).toBe("blocked");
    expect(channelStatusFor(P, conn({ rows: rows.slice(0, 3) })).state).toBe("failed");
    expect(channelStatusFor(P, conn({ rows: rows.slice(0, 2) })).state).toBe("divergent");
    expect(channelStatusFor(P, conn({ rows: rows.slice(0, 2) })).links).toBe(2);
  });

  it("falha e recusa trazem o motivo legível do envio", () => {
    const s = channelStatusFor(P, conn({ rows: [row({ publishStatus: "failed", lastErrorCode: "timeout" })] }));
    expect(s.state).toBe("failed");
    expect(s.detail).toBeTruthy();
    expect(s.detail).not.toBe("timeout");
  });
});

describe("primaryActionFor", () => {
  it("sem pendência, a ação é abrir o produto", () => {
    expect(primaryActionFor([channelStatusFor(P, conn())])).toEqual({ kind: "open", label: "Abrir" });
  });

  it("destaca a pendência mais grave com o nome do canal e leva à seção dele", () => {
    const shopee = channelStatusFor(P, conn({ rows: [row({ divergent: true })] }));
    const ml = channelStatusFor(P, conn({ id: "conn-ml", channel: "mercadolivre", rows: [row({ publishStatus: "failed" })] }));
    expect(primaryActionFor([shopee, ml])).toEqual({
      kind: "review",
      channel: "mercadolivre",
      label: "Revisar pendência do Mercado Livre",
      href: "/painel/canais#estoque-mercadolivre",
    });
    expect(primaryActionFor([shopee])).toMatchObject({ label: "Revisar pendência da Shopee", href: "/painel/canais#estoque-shopee" });
  });

  it("estados sem ação do lojista (enviando, não informado, desligado, sem acesso) não viram pendência", () => {
    const statuses = [
      channelStatusFor(P, conn({ rows: [row({ publishStatus: "sending" })] })),
      channelStatusFor(P, conn({ id: "c2", channel: "mercadolivre", rows: [row({ channelQuantity: null, confirmedQuantity: null })] })),
      channelStatusFor(P, conn({ id: "c3", channel: "tiktokshop", rows: null })),
    ];
    expect(primaryActionFor(statuses).kind).toBe("open");
  });
});

describe("describeBatchResult", () => {
  it("tudo certo", () => {
    expect(describeBatchResult([{ id: "1", name: "A", ok: true }], "ativados")).toBe("1 produto ativado.");
    expect(describeBatchResult([{ id: "1", name: "A", ok: true }, { id: "2", name: "B", ok: true }], "ativados")).toBe("2 produtos ativados.");
  });

  it("falha parcial diz quantos e quais, com o motivo", () => {
    const text = describeBatchResult(
      [
        { id: "1", name: "Camiseta", ok: true },
        { id: "2", name: "Boné", ok: false, message: "produto não encontrado" },
      ],
      "desativados",
    );
    expect(text).toBe("1 de 2 desativados. Não foi possível: Boné (produto não encontrado)");
  });

  it("nada aplicado", () => {
    expect(describeBatchResult([{ id: "2", name: "Boné", ok: false, message: "produto não encontrado" }], "ativados")).toBe(
      "Nenhum produto ativado. Boné: produto não encontrado",
    );
  });
});
