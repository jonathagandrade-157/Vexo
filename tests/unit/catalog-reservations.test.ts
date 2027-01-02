/**
 * JON-222 — reservas do catálogo em lotes e paginadas. Simula o PostgREST:
 * no máximo `max_rows` (1000) linhas por resposta.
 */
import { describe, expect, it } from "vitest";

import { fetchActiveReservations, RESERVATION_ID_BATCH, type ReservationsClient } from "@/features/products/catalog-reservations";

type Row = { inventory_id: string; quantity: number };
const MAX_ROWS = 1000;

function fakeClient(rows: Row[], { failOnCall }: { failOnCall?: number } = {}) {
  const calls: Array<{ ids: string[]; from: number; to: number }> = [];
  const client: ReservationsClient = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            in: (_column, ids) => ({
              order: () => ({
                range: async (from, to) => {
                  calls.push({ ids, from, to });
                  if (failOnCall === calls.length) return { data: null, error: { code: "42501" } };
                  const wanted = new Set(ids);
                  const matching = rows.filter((r) => wanted.has(r.inventory_id));
                  return { data: matching.slice(from, Math.min(to + 1, from + MAX_ROWS)), error: null };
                },
              }),
            }),
          }),
        }),
      }),
    }),
  };
  return { client, calls };
}

describe("fetchActiveReservations", () => {
  it("catálogo com 350 linhas de estoque: lotes de até 100 ids, todos cobertos, soma certa", async () => {
    const ids = Array.from({ length: 350 }, (_, i) => `inv-${i}`);
    const rows = ids.map((id, i) => ({ inventory_id: id, quantity: (i % 3) + 1 }));
    const { client, calls } = fakeClient(rows);
    const totals = await fetchActiveReservations(client, "t", ids);
    expect(calls.every((c) => c.ids.length <= RESERVATION_ID_BATCH)).toBe(true);
    expect(new Set(calls.flatMap((c) => c.ids))).toEqual(new Set(ids));
    expect(calls).toHaveLength(4);
    expect(totals!.size).toBe(350);
    expect([...totals!.values()].reduce((a, b) => a + b, 0)).toBe(rows.reduce((a, r) => a + r.quantity, 0));
  });

  it("lote com mais de 1000 reservas ativas: pagina até o fim, sem perder linhas no limite", async () => {
    const ids = ["inv-a", "inv-b"];
    const rows = [...Array.from({ length: 1500 }, () => ({ inventory_id: "inv-a", quantity: 1 })), { inventory_id: "inv-b", quantity: 7 }];
    const { client, calls } = fakeClient(rows);
    const totals = await fetchActiveReservations(client, "t", ids);
    expect(calls.map((c) => c.from)).toEqual([0, 1000]);
    expect(totals!.get("inv-a")).toBe(1500);
    expect(totals!.get("inv-b")).toBe(7);
  });

  it("erro em qualquer lote: devolve null (o card mostra '—', nunca um reservado parcial)", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `inv-${i}`);
    const { client } = fakeClient(ids.map((id) => ({ inventory_id: id, quantity: 1 })), { failOnCall: 2 });
    expect(await fetchActiveReservations(client, "t", ids)).toBeNull();
  });
});
