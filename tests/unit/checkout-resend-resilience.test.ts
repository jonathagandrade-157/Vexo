import { beforeEach, describe, expect, it, vi } from "vitest";

// JON-222 — envio sem JavaScript e resposta perdida no checkout.

const requestHeaders = vi.hoisted(() => ({ current: new Headers() }));
const rpc = vi.hoisted(() => vi.fn(async () => ({ error: null })));

vi.mock("next/headers", () => ({ headers: async () => requestHeaders.current }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/storefront/resolve-tenant", () => ({
  resolveStorefrontTenant: vi.fn(async () => ({ status: "ready", tenant: { id: "tenant-1", slug: "loja" } })),
}));
vi.mock("@/features/cart/ownership", () => ({ getOwnedActiveCart: vi.fn(async () => ({ id: "cart-1" })) }));
vi.mock("@/features/cart/cart-cookie", () => ({ setCartCredentials: vi.fn() }));
vi.mock("@/lib/supabase/server", () => {
  function query(result: unknown) {
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "eq", "limit"]) chain[method] = () => chain;
    chain.maybeSingle = async () => ({ data: result });
    return chain;
  }
  return {
    createSupabasePublicClient: () => ({
      from: (table: string) => query(table === "products" ? { id: "product-1", slug: "camiseta" } : null),
    }),
    createSupabaseServiceRoleClient: () => ({ rpc }),
  };
});

import { redirect } from "next/navigation";

import { addToCartAction } from "@/features/cart/actions";
import { initialCartActionState } from "@/features/cart/schema";
import { CHECKOUT_CONNECTION_LOST_MESSAGE, withConnectionRecovery } from "@/features/checkout/connection-recovery";

function form(quantity: string) {
  const data = new FormData();
  data.set("productId", "11111111-1111-4111-8111-111111111111");
  data.set("quantity", quantity);
  return data;
}

async function caught(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as Error & { digest?: string };
  }
  throw new Error("expected rejection");
}

describe("adicionar ao carrinho: chamada do navegador x envio nativo", () => {
  beforeEach(() => {
    rpc.mockClear();
  });

  it("chamada do cliente do Next (cabeçalho Next-Action) devolve o estado e fica na página", async () => {
    requestHeaders.current = new Headers({ "next-action": "abc123" });
    const state = await addToCartAction("loja", initialCartActionState, form("3"));
    expect(state).toEqual({ status: "success", message: "Adicionado ao carrinho." });
    expect(rpc).toHaveBeenCalledWith("add_to_cart", expect.objectContaining({ p_cart_id: "cart-1", p_quantity: 3 }));
  });

  it("envio nativo do formulário (sem JavaScript) grava e redireciona para o carrinho", async () => {
    requestHeaders.current = new Headers();
    const error = await caught(addToCartAction("loja", initialCartActionState, form("3")));
    // O status vira 303 na resposta da Action (conferido no navegador).
    expect(error.digest?.split(";").slice(0, 3)).toEqual(["NEXT_REDIRECT", "push", "/loja/loja/carrinho"]);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("produto com variantes todas inativas: o banco recusa e a mensagem diz esgotado, sem 'tente novamente'", async () => {
    requestHeaders.current = new Headers({ "next-action": "abc123" });
    rpc.mockResolvedValueOnce({ error: { code: "23514", message: "this product requires selecting a variant" } } as never);
    const state = await addToCartAction("loja", initialCartActionState, form("1"));
    expect(state).toEqual({ status: "error", message: "Este produto está esgotado no momento." });
  });

  it("erro de validação no envio nativo não grava nem redireciona", async () => {
    requestHeaders.current = new Headers();
    const state = await addToCartAction("loja", initialCartActionState, form("0"));
    expect(state).toEqual({ status: "error", message: "Quantidade inválida." });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("withConnectionRecovery", () => {
  type State = { status: "idle" | "error" | "success"; message?: string };
  const previous: State = { status: "idle" };

  it("repassa o resultado da Action", async () => {
    const action = vi.fn(async () => ({ status: "error" as const, message: "Estoque insuficiente." }));
    await expect(withConnectionRecovery<State>(action)(previous, new FormData())).resolves.toEqual({
      status: "error",
      message: "Estoque insuficiente.",
    });
  });

  it("transforma a falha da chamada (resposta perdida) em aviso em linha", async () => {
    const action = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(withConnectionRecovery<State>(action)(previous, new FormData())).resolves.toEqual({
      status: "error",
      message: CHECKOUT_CONNECTION_LOST_MESSAGE,
    });
  });

  it("nunca engole o redirecionamento do Next para o pedido criado", async () => {
    let redirectError: unknown;
    try {
      redirect("/loja/loja/pedido/1");
    } catch (error) {
      redirectError = error;
    }
    const action = vi.fn(async () => {
      throw redirectError;
    });
    await expect(withConnectionRecovery<State>(action)(previous, new FormData())).rejects.toBe(redirectError);
  });
});
