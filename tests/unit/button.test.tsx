import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Button, buttonClassName } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { PhaseLabels, phaseAnnouncement } from "@/components/ui/phase-labels";
import { SubmitButton } from "@/components/ui/submit-button";

describe("buttonClassName (JON-222 visual 6)", () => {
  it("normal tem 44 px; pequeno tem 36 px visíveis e área de toque estendida", () => {
    expect(buttonClassName()).toContain("min-h-11");
    const small = buttonClassName({ size: "sm" });
    expect(small).toContain("min-h-9");
    expect(small).toContain("before:-inset-y-1");
  });

  it("painel usa tokens do painel; loja usa a cor da loja", () => {
    expect(buttonClassName({ variant: "primary" })).toContain("bg-primary-container");
    expect(buttonClassName({ variant: "primary", surface: "store" })).toContain("bg-[var(--store-primary)]");
    expect(buttonClassName({ variant: "ghost", surface: "store" })).toContain("text-[var(--store-primary-text)]");
    expect(buttonClassName({ variant: "danger" })).toContain("bg-error");
    expect(buttonClassName({ variant: "secondary" })).toContain("border-outline-variant");
  });

  it("pressionado escurece e encolhe para .97; com movimento reduzido, não encolhe", () => {
    const classes = buttonClassName();
    expect(classes).toContain("active:scale-[.97]");
    expect(classes).toContain("active:brightness-90");
    expect(classes).toContain("motion-reduce:active:scale-100");
  });

  it("nenhuma cor fixa fora dos tokens", () => {
    for (const surface of ["panel", "store"] as const) {
      for (const variant of ["primary", "secondary", "ghost", "danger"] as const) {
        expect(buttonClassName({ surface, variant })).not.toMatch(/#[0-9a-f]{3,8}/i);
      }
    }
  });
});

describe("Button", () => {
  it("sem href é <button type=button>; com href é link com a mesma aparência", () => {
    const button = renderToStaticMarkup(<Button>Salvar</Button>);
    expect(button).toMatch(/^<button type="button"/);
    const link = renderToStaticMarkup(
      <Button href="/painel/produtos" variant="secondary">
        Produtos
      </Button>,
    );
    expect(link).toMatch(/^<a /);
    expect(link).toContain('href="/painel/produtos"');
    expect(link).toContain("border-outline-variant");
  });
});

describe("SubmitButton", () => {
  it("sem JavaScript é um submit comum, com o rótulo pronto visível e os outros guardando a largura", () => {
    const html = renderToStaticMarkup(
      <SubmitButton pendingLabel="Salvando…" result={{ status: "idle" }}>
        Salvar
      </SubmitButton>,
    );
    expect(html).toContain('type="submit"');
    expect(html).toContain('data-phase="ready"');
    // pronto visível; trabalhando, salvo e falhou invisíveis e fora do nome acessível.
    expect(html.match(/aria-hidden="true" class="col-start-1 row-start-1[^"]*invisible"/g)).toHaveLength(3);
    expect(html).toContain("Salvando…");
    expect(html).toContain("Salvo");
    expect(html).toContain("Tentar de novo");
    expect(html).toContain('role="status"');
  });

  it("sem `result` não há estado de salvo nem de falha", () => {
    const html = renderToStaticMarkup(<SubmitButton pendingLabel="Entrando…">Entrar</SubmitButton>);
    expect(html).not.toContain("Salvo");
    expect(html).not.toContain("Tentar de novo");
  });

  it("não usa o brilho de IA", () => {
    const html = renderToStaticMarkup(<SubmitButton>Salvar</SubmitButton>);
    expect(html).not.toContain("auto_awesome");
    expect(html).not.toContain("ai-glow");
  });
});

describe("PhaseLabels e anúncios", () => {
  it("trabalhando mostra o spinner (que para com movimento reduzido)", () => {
    const html = renderToStaticMarkup(
      <PhaseLabels pendingLabel="Confirmando…" phase="working">
        Confirmar
      </PhaseLabels>,
    );
    expect(html).toContain("animate-spin");
    expect(html).toContain("motion-reduce:animate-none");
  });

  it("texto do role=status por estado", () => {
    expect(phaseAnnouncement("ready", { pending: "Salvando…", success: "Salvo" })).toBe("");
    expect(phaseAnnouncement("working", { pending: "Salvando…", success: "Salvo" })).toBe("Salvando…");
    expect(phaseAnnouncement("success", { pending: "Salvando…", success: "Salvo" })).toBe("Salvo");
    expect(phaseAnnouncement("failed", { pending: "Salvando…", success: "Salvo" })).toMatch(/tente de novo/);
  });
});

describe("CopyButton", () => {
  it("rótulo e 'Copiado' na mesma célula; aviso de bloqueio reservado", () => {
    const html = renderToStaticMarkup(<CopyButton data-testid="x" label="Copiar código" noticeTestId="x-failed" value="BR123" />);
    expect(html).toContain("Copiar código");
    expect(html).toContain("Copiado");
    expect(html).toContain('data-testid="x-failed"');
    expect(html).toContain('type="button"');
  });

  it("sem valor, desligado", () => {
    expect(renderToStaticMarkup(<CopyButton value="" />)).toContain("disabled");
  });
});
