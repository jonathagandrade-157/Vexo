/**
 * JON-266 D — visão geral do MASTER (renderização): estado vazio honesto, ordem de urgência, links diretos com o caminho de volta,
 * "sem dado" onde o banco não guarda histórico, e nenhum valor em dinheiro para quem não é MASTER.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Os números animados só existem no cliente; aqui valem pelo texto que o leitor de tela anuncia.
vi.mock("@/components/ui/animated-number", () => ({
  AnimatedCount: ({ value, text }: { value: number; text?: string }) => <span>{text ?? String(value)}</span>,
  AnimatedMoney: ({ cents }: { cents: number }) => <span>{new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100)}</span>,
}));

import { AttentionSection, IndicatorsSection } from "@/components/master/overview";
import type { MasterAttention, MasterIndicators } from "@/features/master/overview-data";

const empty = { items: [], total: 0, capped: false };
const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";

const attention: MasterAttention = {
  overdue: { items: [{ tenantId: T1, tenantName: "Loja Atrasada", planName: "Pro", daysOverdue: 9, amountCents: 9990 }], total: 1, capped: false },
  failedPayments: {
    items: [{ tenantId: T2, tenantName: "Loja Cobrança", failedAt: "2026-12-29T12:00:00Z", amountCents: 4990, reason: null }],
    total: 7,
    capped: false,
  },
  channelErrors: { items: [{ tenantId: T1, tenantName: "Loja Atrasada", channel: "shopee", kind: "needs_reconnection", errorCode: null, since: null }], total: 1, capped: false },
  trialsEnding: { items: [{ tenantId: T2, tenantName: "Loja Trial", endsAt: "2027-01-02T00:00:00Z", daysLeft: 2 }], total: 1, capped: false },
};

describe("AttentionSection", () => {
  it("sem nada pendente diz isso em vez de mostrar blocos zerados", () => {
    const html = renderToStaticMarkup(
      <AttentionSection attention={{ overdue: empty, failedPayments: empty, channelErrors: empty, trialsEnding: empty }} canSeeMoney />,
    );
    expect(html).toContain('data-testid="master-attention-empty"');
    expect(html).not.toContain("master-attention-overdue");
  });

  it("grupos em ordem de urgência, cada item com link para a loja e o caminho de volta", () => {
    const html = renderToStaticMarkup(<AttentionSection attention={attention} canSeeMoney />);
    const order = ["master-attention-overdue", "master-attention-failed", "master-attention-channels", "master-attention-trials"].map((id) => html.indexOf(`data-testid="${id}"`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain(`/master/lojas/${T1}?voltar=%2Fmaster%2Flojas%3Fassinatura%3Dpast_due`);
    expect(html).toContain(`/master/lojas/${T2}?voltar=%2Fmaster%2Ftrials%3Ftrial%3Dending`);
    expect(html).toContain("9 dias de atraso");
    expect(html).toContain("faltam 2 dias");
    expect(html).toContain("Shopee: precisa reconectar");
    // O total real vem do banco, não do tamanho da lista mostrada.
    expect(html).toContain("e mais 6.");
  });

  it("MASTER vê os valores; suporte vê a mesma fila sem nenhum valor em dinheiro", () => {
    const master = renderToStaticMarkup(<AttentionSection attention={attention} canSeeMoney />);
    expect(master).toContain("R$");
    const support = renderToStaticMarkup(<AttentionSection attention={{ ...attention, overdue: { ...attention.overdue, items: attention.overdue.items.map((i) => ({ ...i, amountCents: null })) }, failedPayments: empty }} canSeeMoney={false} />);
    expect(support).not.toContain("R$");
    expect(support).toContain("9 dias de atraso");
  });
});

const indicators = (money: MasterIndicators["money"]): MasterIndicators => ({
  activeTenants: 12,
  activeTrials: 3,
  newTenants: { value: 5, variation: { kind: "change", percent: 25, direction: "up" } },
  trialConversion: { percent: null, ended: 0, converted: 0, deltaPoints: null },
  cancellations: { value: 2, variation: { kind: "new" } },
  money,
});

describe("IndicatorsSection", () => {
  it("diz 'sem dado' onde não há como calcular, em vez de inventar número", () => {
    const html = renderToStaticMarkup(
      <IndicatorsSection indicators={indicators({ mrr: { cents: 0, counted: 0, withoutPrice: 2 }, receivedCents: 0, receivedVariation: { kind: "flat" }, mrrVariation: { kind: "none" }, truncated: false })} />,
    );
    expect(html).toContain("Sem dado");
    expect(html).toContain("Nenhum trial terminou no período");
    expect(html).toContain("+25% contra os 30 dias anteriores");
    expect(html).toContain("Novo: nada nos 30 dias anteriores");
    expect(html).toContain("Variação: sem dado (o banco não guarda o MRR de ontem)");
    // Assinatura ativa sem preço no plano fica fora do MRR e isso é dito.
    expect(html).toContain("2 assinaturas ativas ficam fora");
  });

  it("para quem não é MASTER a receita nem aparece", () => {
    const html = renderToStaticMarkup(<IndicatorsSection indicators={indicators(null)} />);
    expect(html).toContain("master-indicator-money-restricted");
    expect(html).not.toContain("master-indicator-mrr");
    expect(html).not.toContain("master-indicator-received");
  });

  it("cancelar subindo é ruim e entrar loja subindo é bom: a cor segue o sentido", () => {
    const html = renderToStaticMarkup(
      <IndicatorsSection
        indicators={{ ...indicators(null), cancellations: { value: 4, variation: { kind: "change", percent: 100, direction: "up" } }, newTenants: { value: 4, variation: { kind: "change", percent: 100, direction: "up" } } }}
      />,
    );
    const cancel = html.slice(html.indexOf("master-indicator-cancellations"), html.indexOf("master-indicator-money-restricted"));
    expect(cancel).toContain("text-error");
    const fresh = html.slice(html.indexOf("master-indicator-new-tenants"), html.indexOf("master-indicator-conversion"));
    expect(fresh).toContain("text-success");
  });
});
