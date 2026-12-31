import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { scheduleNavigationRetry } from "@/features/products/navigation-retry";

/**
 * JON-272 parte C — a nova tentativa de navegação do formulário de produto. O defeito: ela comparava só a URL, então quem
 * publicava, voltava e abria "Adicionar produto" dentro de 2 s era arrancado do formulário novo (mesma URL, outra tela) e
 * levado ao produto anterior. A tentativa precisa morrer com o formulário que a agendou.
 */
describe("scheduleNavigationRetry", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const FORM = "/painel/produtos/novo";
  const TARGET = "/painel/produtos/abc/editar";

  it("repete a navegação, uma vez, se passado o prazo a tela ainda é a do formulário (a navegação foi descartada)", () => {
    const replace = vi.fn();
    scheduleNavigationRetry({ target: TARGET, formLocation: FORM, delayMs: 2000, readLocation: () => FORM, replace });
    vi.advanceTimersByTime(1999);
    expect(replace).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(TARGET);
    vi.advanceTimersByTime(10_000);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("não tira a pessoa de outra página: se a URL já é outra no prazo, não faz nada", () => {
    const replace = vi.fn();
    scheduleNavigationRetry({ target: TARGET, formLocation: FORM, delayMs: 2000, readLocation: () => TARGET, replace });
    vi.advanceTimersByTime(5000);
    expect(replace).not.toHaveBeenCalled();
  });

  it("a causa do flake: o formulário desmonta (cancel) e a pessoa volta à MESMA URL em outra tela; a tentativa antiga não age", () => {
    const replace = vi.fn();
    const cancel = scheduleNavigationRetry({ target: TARGET, formLocation: FORM, delayMs: 2000, readLocation: () => FORM, replace });
    // Publicou, a navegação deu certo, o formulário desmontou...
    cancel();
    // ...a pessoa tocou em Voltar e em Adicionar produto: a URL é de novo a do formulário, numa tela nova.
    vi.advanceTimersByTime(5000);
    expect(replace).not.toHaveBeenCalled();
  });

  it("cancelar duas vezes é inofensivo", () => {
    const replace = vi.fn();
    const cancel = scheduleNavigationRetry({ target: TARGET, formLocation: FORM, delayMs: 2000, readLocation: () => FORM, replace });
    cancel();
    cancel();
    vi.advanceTimersByTime(5000);
    expect(replace).not.toHaveBeenCalled();
  });
});
