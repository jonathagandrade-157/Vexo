import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/master/current-admin", () => ({ getCurrentPlatformAdmin: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServiceRoleClient: vi.fn() }));
vi.mock("@/lib/vercel/domains", () => ({ addVercelDomain: vi.fn(), getVercelDomain: vi.fn(), getVercelDomainConfig: vi.fn(), removeVercelDomain: vi.fn() }));
vi.mock("@/lib/security/domain-challenge", () => ({ checkDomainChallengeTxt: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { connectDomainAction, removeDomainAction } from "@/features/master/domains-actions";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { addVercelDomain, removeVercelDomain } from "@/lib/vercel/domains";

const ID = "11111111-1111-4111-8111-111111111111";
const TENANT = "22222222-2222-4222-8222-222222222222";

function fakeDb(row: Record<string, unknown> | null) {
  const calls = { update: [] as unknown[], deleted: 0 };
  const client = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row }) }) }),
      update: (values: unknown) => {
        calls.update.push(values);
        return { eq: () => ({ eq: async () => ({ error: null }) }) };
      },
      delete: () => {
        calls.deleted += 1;
        return { eq: () => ({ eq: async () => ({ error: null }) }) };
      },
    }),
  };
  vi.mocked(createSupabaseServiceRoleClient).mockReturnValue(client as never);
  return calls;
}

const activeRow = { id: ID, tenant_id: TENANT, domain: "loja.com.br", domain_type: "custom", status: "active", vercel_registered_at: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCurrentPlatformAdmin).mockResolvedValue({ userId: "admin-1", role: "MASTER" } as never);
});

describe("connectDomainAction / removeDomainAction", () => {
  it("suporte, sem sessão e id inválido são recusados antes de ler o banco", async () => {
    vi.mocked(getCurrentPlatformAdmin).mockResolvedValueOnce({ userId: "s", role: "SUPPORT_AGENT" } as never);
    expect((await connectDomainAction(ID)).status).toBe("error");
    vi.mocked(getCurrentPlatformAdmin).mockResolvedValueOnce(null);
    expect((await removeDomainAction(ID)).status).toBe("error");
    expect((await connectDomainAction("nao-e-id")).message).toBe("Domínio inválido.");
    expect(createSupabaseServiceRoleClient).not.toHaveBeenCalled();
    expect(addVercelDomain).not.toHaveBeenCalled();
    expect(removeVercelDomain).not.toHaveBeenCalled();
  });

  it("conectar exige posse confirmada: domínio pendente nunca chega à Vercel", async () => {
    fakeDb({ ...activeRow, status: "pending" });
    const result = await connectDomainAction(ID);
    expect(result.status).toBe("error");
    expect(result.message).toContain("Confirme a posse");
    expect(addVercelDomain).not.toHaveBeenCalled();
  });

  it("conectar com posse confirmada registra na Vercel e grava o estado", async () => {
    const calls = fakeDb(activeRow);
    vi.mocked(addVercelDomain).mockResolvedValueOnce({ ok: true, domain: { name: "loja.com.br", verified: false } } as never);
    const result = await connectDomainAction(ID);
    expect(addVercelDomain).toHaveBeenCalledWith("loja.com.br");
    expect(result.status).toBe("success");
    expect(calls.update[0]).toMatchObject({ vercel_domain_status: "registering" });
  });

  it("remover interrompe sem apagar se a Vercel falhar de verdade", async () => {
    const calls = fakeDb({ ...activeRow, vercel_registered_at: "2026-01-01T00:00:00Z" });
    vi.mocked(removeVercelDomain).mockResolvedValueOnce({ ok: false, code: "api_error" } as never);
    const result = await removeDomainAction(ID);
    expect(result.status).toBe("error");
    expect(result.message).toContain("nada foi apagado");
    expect(calls.deleted).toBe(0);
  });

  it("remover apaga quando a Vercel já não conhece o domínio (not_found) ou nunca foi conectado", async () => {
    let calls = fakeDb({ ...activeRow, vercel_registered_at: "2026-01-01T00:00:00Z" });
    vi.mocked(removeVercelDomain).mockResolvedValueOnce({ ok: false, code: "not_found" } as never);
    expect((await removeDomainAction(ID)).status).toBe("success");
    expect(calls.deleted).toBe(1);

    calls = fakeDb(activeRow);
    expect((await removeDomainAction(ID)).status).toBe("success");
    expect(removeVercelDomain).toHaveBeenCalledTimes(1);
    expect(calls.deleted).toBe(1);
  });

  it("domínio que não é próprio (ou não existe) não é encontrado", async () => {
    fakeDb({ ...activeRow, domain_type: "subdomain" });
    expect((await removeDomainAction(ID)).message).toBe("Domínio não encontrado.");
    fakeDb(null);
    expect((await connectDomainAction(ID)).message).toBe("Domínio não encontrado.");
  });
});
