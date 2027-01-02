"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import {
  confirmPickupAction,
  saveBranchAction,
  saveCommissionRuleAction,
  saveRegisterAction,
  setMemberBranchesAction,
  transferPickupAction,
} from "@/features/sales-team/sales-team-actions";

const input = "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "w-fit rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-60";
const secondary = "w-fit rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60";

type Msg = { kind: "error" | "success"; text: string } | null;

function Message({ value, testId }: { value: Msg; testId: string }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid={testId} role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

function useAction() {
  const router = useRouter();
  const [message, setMessage] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, success: string, after?: () => void) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setMessage({ kind: "error", text: r.error });
        return;
      }
      setMessage({ kind: "success", text: success });
      after?.();
      router.refresh();
    });
  return { message, pending, run };
}

// ---------------------------------------------------------------------
// Retiradas
// ---------------------------------------------------------------------

export function PickupTransferButton({ pickupId }: { pickupId: string }) {
  const { message, pending, run } = useAction();
  const keyRef = useRef(crypto.randomUUID());
  return (
    <div className="flex flex-col gap-1">
      <button className={secondary} data-testid="pickup-transfer" disabled={pending} onClick={() => run(() => transferPickupAction({ pickupId, key: keyRef.current }), "Transferência registrada.")} type="button">
        Registrar envio para a filial de retirada
      </button>
      <Message testId="pickup-transfer-message" value={message} />
    </div>
  );
}

export function PickupConfirmForm({ pickupId }: { pickupId: string }) {
  const { message, pending, run } = useAction();
  const [code, setCode] = useState("");
  const [pickedBy, setPickedBy] = useState("");
  return (
    <form
      className="flex flex-col gap-2"
      data-testid="pickup-confirm-form"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => confirmPickupAction({ pickupId, code, pickedBy }), "Entrega registrada.");
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <input aria-label="Código de retirada" className={input} data-testid="pickup-code" inputMode="numeric" maxLength={6} onChange={(e) => setCode(e.target.value)} placeholder="Código de 6 dígitos" value={code} />
        <input aria-label="Quem retirou" className={input} data-testid="pickup-picked-by" maxLength={120} onChange={(e) => setPickedBy(e.target.value)} placeholder="Nome de quem retirou" value={pickedBy} />
      </div>
      <button className={primary} data-testid="pickup-confirm" disabled={pending} type="submit">
        Entregar ao cliente
      </button>
      <Message testId="pickup-confirm-message" value={message} />
    </form>
  );
}

// ---------------------------------------------------------------------
// Comissões
// ---------------------------------------------------------------------

export function CommissionRuleForm({ userId, label, current }: { userId: string | null; label: string; current: string }) {
  const { message, pending, run } = useAction();
  const [percent, setPercent] = useState(current);
  const testId = userId ? `commission-rule-${userId}` : "commission-rule-default";
  return (
    <form
      className="flex flex-col gap-2"
      data-testid={testId}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveCommissionRuleAction({ userId, percent }), "Taxa salva. Vale para as próximas vendas.");
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="font-label text-label-md text-on-surface">{label}</span>
        <span className="flex gap-2">
          <input className={`${input} w-28`} data-testid={`${testId}-input`} inputMode="decimal" onChange={(e) => setPercent(e.target.value)} placeholder="%" value={percent} />
          <button className={secondary} data-testid={`${testId}-save`} disabled={pending} type="submit">
            Salvar
          </button>
        </span>
      </label>
      <Message testId={`${testId}-message`} value={message} />
    </form>
  );
}

// ---------------------------------------------------------------------
// Filiais e caixas
// ---------------------------------------------------------------------

export function BranchForm({ branch }: { branch?: { id: string; name: string; isActive: boolean; isDefault: boolean } }) {
  const { message, pending, run } = useAction();
  const [name, setName] = useState(branch?.name ?? "");
  const [active, setActive] = useState(branch?.isActive ?? true);
  const testId = branch ? `branch-form-${branch.id}` : "branch-form-new";
  return (
    <form
      className="flex flex-col gap-2"
      data-testid={testId}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveBranchAction({ branchId: branch?.id ?? null, name, isActive: active }), branch ? "Filial salva." : "Filial criada com o Caixa 1 e um depósito com o mesmo nome.", () => {
          if (!branch) setName("");
        });
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">{branch ? "Nome da filial" : "Nova filial"}</span>
          <input className={input} data-testid={`${testId}-name`} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Loja Centro" value={name} />
        </label>
        <button className={branch ? secondary : primary} data-testid={`${testId}-save`} disabled={pending} type="submit">
          {branch ? "Salvar" : "Criar filial"}
        </button>
      </div>
      {branch && !branch.isDefault ? (
        <label className="flex items-center gap-2 font-body text-body-sm text-on-surface">
          <input checked={active} onChange={(e) => setActive(e.target.checked)} type="checkbox" />
          Filial ativa
        </label>
      ) : null}
      <Message testId={`${testId}-message`} value={message} />
    </form>
  );
}

export function RegisterForm({ branchId, register }: { branchId: string; register?: { id: string; name: string; isActive: boolean; open: boolean } }) {
  const { message, pending, run } = useAction();
  const [name, setName] = useState(register?.name ?? "");
  const testId = register ? `register-form-${register.id}` : `register-form-new-${branchId}`;
  return (
    <form
      className="flex flex-col gap-1"
      data-testid={testId}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveRegisterAction({ registerId: register?.id ?? null, branchId, name, isActive: register?.isActive ?? true }), register ? "Caixa salvo." : "Caixa criado.", () => {
          if (!register) setName("");
        });
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label={register ? `Nome do ${register.name}` : "Nome do novo caixa"} className={`${input} max-w-[220px]`} data-testid={`${testId}-name`} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Caixa 2" value={name} />
        <button className={secondary} data-testid={`${testId}-save`} disabled={pending} type="submit">
          {register ? "Renomear" : "Adicionar caixa"}
        </button>
        {register ? (
          <button
            className={secondary}
            disabled={pending || (register.isActive && register.open)}
            onClick={() => run(() => saveRegisterAction({ registerId: register.id, branchId, name: register.name, isActive: !register.isActive }), register.isActive ? "Caixa desativado." : "Caixa reativado.")}
            title={register.isActive && register.open ? "Feche o caixa antes de desativar" : undefined}
            type="button"
          >
            {register.isActive ? "Desativar" : "Reativar"}
          </button>
        ) : null}
      </div>
      <Message testId={`${testId}-message`} value={message} />
    </form>
  );
}

export function MemberBranchesForm({ member, branches }: { member: { userId: string; name: string; role: string; branchIds: string[] }; branches: Array<{ id: string; name: string }> }) {
  const { message, pending, run } = useAction();
  const [selected, setSelected] = useState<string[]>(member.branchIds);
  return (
    <form
      className="flex flex-col gap-2"
      data-testid={`member-branches-${member.userId}`}
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setMemberBranchesAction({ userId: member.userId, branchIds: selected }), selected.length === 0 ? "Atua em todas as filiais." : "Acesso salvo.");
      }}
    >
      <div className="flex flex-wrap gap-3">
        {branches.map((b) => (
          <label className="flex items-center gap-2 font-body text-body-sm text-on-surface" key={b.id}>
            <input
              checked={selected.includes(b.id)}
              data-testid={`member-branch-${member.userId}-${b.id}`}
              onChange={(e) => setSelected((prev) => (e.target.checked ? [...prev, b.id] : prev.filter((x) => x !== b.id)))}
              type="checkbox"
            />
            {b.name}
          </label>
        ))}
      </div>
      <p className="font-body text-body-sm text-on-surface-variant">{selected.length === 0 ? "Nenhuma marcada: atua em todas as filiais." : "Atua só nas filiais marcadas."}</p>
      <button className={secondary} data-testid={`member-branches-save-${member.userId}`} disabled={pending} type="submit">
        Salvar acesso
      </button>
      <Message testId={`member-branches-message-${member.userId}`} value={message} />
    </form>
  );
}
