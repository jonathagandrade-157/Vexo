import { describe, expect, it } from "vitest";

import {
  buildCouponLink,
  couponLinkTargetPath,
  couponNoticeText,
  parseCouponFieldError,
  parseCouponLinkTarget,
  parseCouponNotice,
  readPendingCouponCode,
  serializeCouponFieldError,
  serializeCouponNotice,
} from "@/features/coupons/coupon-link";
import { couponSubmitRefusal } from "@/features/coupons/coupon-rules";
import { friendlyCheckoutError } from "@/features/checkout/schema";

describe("link do cupom: destino", () => {
  it("produto e categoria com slug válido", () => {
    expect(parseCouponLinkTarget(new URLSearchParams("produto=camiseta-azul"))).toEqual({ kind: "product", slug: "camiseta-azul" });
    expect(parseCouponLinkTarget(new URLSearchParams("categoria=verao"))).toEqual({ kind: "category", slug: "verao" });
  });

  it("sem destino ou destino fora do formato vira o início da loja", () => {
    for (const query of ["", "produto=", "produto=../../painel", "produto=https://evil.example", "categoria=%2F%2Fevil.example", "produto=A-B", "produto=-x"]) {
      expect(parseCouponLinkTarget(new URLSearchParams(query))).toEqual({ kind: "home" });
    }
  });

  it("caminho sempre interno à loja", () => {
    expect(couponLinkTargetPath("minha-loja", { kind: "home" })).toBe("/loja/minha-loja");
    // Domínio próprio: caminho limpo, que o proxy reescreve para /loja/<loja>.
    expect(couponLinkTargetPath("minha-loja", { kind: "home" }, { customDomain: true })).toBe("/");
    expect(couponLinkTargetPath("minha-loja", { kind: "product", slug: "vaso" }, { customDomain: true })).toBe("/produto/vaso");
    expect(couponLinkTargetPath("minha-loja", { kind: "category", slug: "casa" }, { customDomain: true })).toBe("/?categoria=casa");
    expect(buildCouponLink("https://minhaloja.com.br", "minha-loja", "verao10", { kind: "home" }, { customDomain: true })).toBe(
      "https://minhaloja.com.br/cupom/VERAO10",
    );
    expect(couponLinkTargetPath("minha-loja", { kind: "product", slug: "camiseta" })).toBe("/loja/minha-loja/produto/camiseta");
    expect(couponLinkTargetPath("minha-loja", { kind: "category", slug: "verao" })).toBe("/loja/minha-loja?categoria=verao");
  });
});

describe("link do cupom: montagem e leitura", () => {
  it("monta o link com o código normalizado e o destino", () => {
    expect(buildCouponLink("https://vexo.example", "minha-loja", " verao10 ", { kind: "home" })).toBe("https://vexo.example/loja/minha-loja/cupom/VERAO10");
    expect(buildCouponLink("https://vexo.example", "minha-loja", "VERAO10", { kind: "product", slug: "camiseta" })).toBe(
      "https://vexo.example/loja/minha-loja/cupom/VERAO10?produto=camiseta",
    );
    expect(buildCouponLink("https://vexo.example", "minha-loja", "VERAO10", { kind: "category", slug: "verao" })).toBe(
      "https://vexo.example/loja/minha-loja/cupom/VERAO10?categoria=verao",
    );
  });

  it("código do cookie: normaliza e ignora o que estiver fora do formato", () => {
    expect(readPendingCouponCode("verao10")).toBe("VERAO10");
    expect(readPendingCouponCode(undefined)).toBeNull();
    expect(readPendingCouponCode("")).toBeNull();
    expect(readPendingCouponCode("<script>")).toBeNull();
  });

  it("aviso do cupom que não entrou: ida e volta, e texto com o cupom mantido", () => {
    const raw = serializeCouponNotice({ code: "VERAO10", message: "Este cupom expirou.", kept: "BEMVINDO" });
    const notice = parseCouponNotice(raw);
    expect(notice).toEqual({ code: "VERAO10", message: "Este cupom expirou.", kept: "BEMVINDO" });
    expect(couponNoticeText(notice!)).toBe("O cupom VERAO10 do link não entrou: Este cupom expirou. O cupom BEMVINDO continua aplicado.");
    expect(couponNoticeText({ code: "VERAO10", message: "Este cupom expirou.", kept: null })).toBe("O cupom VERAO10 do link não entrou: Este cupom expirou.");
  });

  it("aviso adulterado ou inválido é ignorado", () => {
    expect(parseCouponNotice("{")).toBeNull();
    expect(parseCouponNotice(JSON.stringify({ c: "<b>", m: "x" }))).toBeNull();
    expect(parseCouponNotice(JSON.stringify({ c: "VERAO10" }))).toBeNull();
    expect(parseCouponNotice(JSON.stringify({ c: "VERAO10", m: "x".repeat(500), k: 3 }))).toEqual({ code: "VERAO10", message: "x".repeat(200), kept: null });
  });
});

describe("cupom sem JavaScript e recusa no envio", () => {
  it("erro do campo atravessa o redirect e ignora valor adulterado", () => {
    expect(parseCouponFieldError(serializeCouponFieldError({ message: "Cupom inválido. Confira o código.", code: "NAOEXISTE9" }))).toEqual({
      message: "Cupom inválido. Confira o código.",
      code: "NAOEXISTE9",
    });
    expect(parseCouponFieldError(undefined)).toBeNull();
    expect(parseCouponFieldError("x")).toBeNull();
    expect(parseCouponFieldError(JSON.stringify({ m: "" }))).toBeNull();
  });

  it("recusa no envio: relê a prévia só quando ela também vai mostrar a recusa", () => {
    expect(couponSubmitRefusal("coupon_sold_out")).toEqual({ refreshPreview: true });
    expect(couponSubmitRefusal("coupon_expired")).toEqual({ refreshPreview: true });
    expect(couponSubmitRefusal("coupon_customer_limit")).toEqual({ refreshPreview: false });
    expect(couponSubmitRefusal("coupon_no_shipping")).toEqual({ refreshPreview: false });
    expect(couponSubmitRefusal("insufficient stock")).toBeNull();
    expect(friendlyCheckoutError("coupon_sold_out")).toBe("Este cupom esgotou. O pedido não foi criado. O resumo já mostra o total sem o desconto: confira e envie de novo.");
    expect(friendlyCheckoutError("coupon_customer_limit")).toBe("Você já usou este cupom o número de vezes permitido.");
  });
});
