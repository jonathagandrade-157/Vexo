"use client";

import { useRef, useState, useTransition } from "react";

import { saveCustomerAction, searchCustomersAction } from "@/features/sales-team/sales-team-actions";

const INPUT =
  "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface-container-lowest px-3 py-2 font-body text-body-md text-on-surface placeholder:text-on-surface-variant focus:border-primary/50 focus:outline-none";
const LINK = "font-label text-label-md text-primary underline disabled:opacity-50";

export type PickedCustomer = { id: string; name: string } | null;

/**
 * Busca o cliente por nome, telefone, e-mail ou CPF; cadastro rápido com
 * nome e telefone para o balcão (editar fica com quem gerencia clientes).
 */
export function CustomerPicker({ value, onChange, testId = "customer-picker" }: { value: PickedCustomer; onChange: (customer: PickedCustomer) => void; testId?: string }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Array<{ id: string; name: string; detail: string }>>([]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const requestRef = useRef(0);

  if (value) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2" data-testid={`${testId}-selected`}>
        <span className="font-body text-body-md text-on-surface">{value.name}</span>
        <button className={LINK} onClick={() => onChange(null)} type="button">
          Trocar cliente
        </button>
      </div>
    );
  }

  function search(term: string) {
    setQuery(term);
    setMessage(null);
    const id = ++requestRef.current;
    if (term.trim().length < 2) {
      setResults([]);
      return;
    }
    start(async () => {
      const r = await searchCustomersAction({ query: term });
      if (id !== requestRef.current) return;
      if (!r.ok) {
        setMessage(r.error);
        return;
      }
      setResults(r.data);
      if (r.data.length === 0) setMessage("Nenhum cliente encontrado.");
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <input
        aria-label="Buscar cliente"
        className={INPUT}
        data-testid={`${testId}-search`}
        onChange={(e) => search(e.target.value)}
        placeholder="Nome, telefone, e-mail ou CPF"
        type="search"
        value={query}
      />
      {results.length > 0 ? (
        <ul className="flex flex-col divide-y divide-outline-variant/20 rounded-lg border border-outline-variant/30">
          {results.map((c) => (
            <li key={c.id}>
              <button
                className="flex w-full flex-col items-start px-3 py-2 text-left hover:bg-surface-container-high"
                data-testid={`${testId}-option`}
                onClick={() => {
                  onChange({ id: c.id, name: c.name });
                  setResults([]);
                  setQuery("");
                }}
                type="button"
              >
                <span className="font-body text-body-md text-on-surface">{c.name}</span>
                {c.detail ? <span className="font-body text-body-sm text-on-surface-variant">{c.detail}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {message ? <p className="font-body text-body-sm text-on-surface-variant" role="status">{message}</p> : null}
      {creating ? (
        <div className="flex flex-col gap-2 rounded-lg border border-outline-variant/30 p-3">
          <input aria-label="Nome do novo cliente" className={INPUT} data-testid={`${testId}-new-name`} onChange={(e) => setNewName(e.target.value)} placeholder="Nome" value={newName} />
          <input aria-label="Telefone do novo cliente" className={INPUT} data-testid={`${testId}-new-phone`} inputMode="tel" onChange={(e) => setNewPhone(e.target.value)} placeholder="Telefone com DDD (opcional)" value={newPhone} />
          <div className="flex flex-wrap gap-3">
            <button
              className="rounded-lg bg-primary-container px-3 py-2 font-label text-label-md text-on-primary-container disabled:opacity-50"
              data-testid={`${testId}-new-save`}
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await saveCustomerAction({ name: newName, email: "", phone: newPhone, document: "" });
                  if (!r.ok) {
                    // Telefone já cadastrado: mostra quem é, para usar o cadastro existente.
                    if (r.error.startsWith("Já existe um cliente") && newPhone.trim()) {
                      setCreating(false);
                      search(newPhone.replace(/\D/g, "").slice(-8));
                      setMessage(`${r.error} Escolha o cadastro abaixo.`);
                      return;
                    }
                    setMessage(r.error);
                    return;
                  }
                  onChange({ id: r.data.customerId, name: newName.trim() });
                  setCreating(false);
                  setNewName("");
                  setNewPhone("");
                })
              }
              type="button"
            >
              Cadastrar e usar
            </button>
            <button className={LINK} onClick={() => setCreating(false)} type="button">
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <button className={`${LINK} w-fit`} data-testid={`${testId}-new`} onClick={() => setCreating(true)} type="button">
          Cadastrar cliente
        </button>
      )}
    </div>
  );
}
