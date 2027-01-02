"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import {
  deliveredAction,
  labelAction,
  newPackageAction,
  openFulfillmentAction,
  packAction,
  pickupAction,
  removeItemAction,
  scanAction,
  shipAction,
} from "@/features/fulfillment/fulfillment-actions";
import type { FulfillmentPackage } from "@/features/fulfillment/fulfillment-data";
import { METHOD_LABELS, PACKAGE_STATUS_LABELS } from "@/features/fulfillment/fulfillment-schema";

const input = "w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface";
const primary = "rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container disabled:opacity-60";
const secondary = "rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50 disabled:opacity-60";

type Msg = { kind: "error" | "success"; text: string } | null;

function Message({ value, testId }: { value: Msg; testId: string }) {
  if (!value) return null;
  return (
    <p className={`font-body text-body-sm ${value.kind === "error" ? "text-error" : "text-primary"}`} data-testid={testId} role={value.kind === "error" ? "alert" : "status"}>
      {value.text}
    </p>
  );
}

/**
 * Uma chave por intenção: clique duplo ou reenvio reaproveita a mesma chave
 * até a resposta chegar, e o banco devolve 'duplicate' em vez de repetir.
 */
function useIntentKeys() {
  const keys = useRef(new Map<string, string>());
  return {
    get(intent: string) {
      let k = keys.current.get(intent);
      if (!k) {
        k = crypto.randomUUID();
        keys.current.set(intent, k);
      }
      return k;
    },
    clear(intent: string) {
      keys.current.delete(intent);
    },
  };
}

export function OpenFulfillmentButton({ sourceType, sourceId, label }: { sourceType: string; sourceId: string; label: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-start gap-1">
      <button
        className={primary}
        data-testid="fulfillment-open"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await openFulfillmentAction(sourceType, sourceId);
            if (r.ok) router.push(`/painel/expedicao/${r.data.id}`);
            else setError(r.error);
          })
        }
        type="button"
      >
        {pending ? "Abrindo…" : label}
      </button>
      {error ? <Message testId="fulfillment-open-error" value={{ kind: "error", text: error }} /> : null}
    </div>
  );
}

export function NewPackageButtons({ fulfillmentId, allowPickup }: { fulfillmentId: string; allowPickup: boolean }) {
  const router = useRouter();
  const keys = useIntentKeys();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<Msg>(null);
  const create = (method: "shipping" | "pickup") =>
    start(async () => {
      const r = await newPackageAction(keys.get(`new:${method}`), fulfillmentId, method);
      keys.clear(`new:${method}`);
      if (r.ok) {
        setMessage(null);
        router.refresh();
      } else setMessage({ kind: "error", text: r.error });
    });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <button className={secondary} data-testid="package-new-shipping" disabled={pending} onClick={() => create("shipping")} type="button">
          + Volume para envio
        </button>
        {allowPickup ? (
          <button className={secondary} data-testid="package-new-pickup" disabled={pending} onClick={() => create("pickup")} type="button">
            + Volume para retirada na loja
          </button>
        ) : null}
      </div>
      <Message testId="package-new-message" value={message} />
    </div>
  );
}

/** `buyerSeesPickupCode`: pedido do site, em que o comprador vê o código na página do pedido (JON-222 visual 5). */
export function PackageCard({ fulfillmentId, pkg, buyerSeesPickupCode = false }: { fulfillmentId: string; pkg: FulfillmentPackage; buyerSeesPickupCode?: boolean }) {
  const router = useRouter();
  const keys = useIntentKeys();
  const [pending, start] = useTransition();
  // Leitura com transição própria e botão sempre ativo: com o botão padrão
  // desabilitado o navegador ignora o Enter, e o leitor de código de barras
  // (que envia Enter a cada peça) perderia leituras.
  const [, startScan] = useTransition();
  const [message, setMessage] = useState<Msg>(null);
  const [code, setCode] = useState("");
  const [carrier, setCarrier] = useState(pkg.carrier ?? "");
  const [tracking, setTracking] = useState(pkg.trackingCode ?? "");
  const [pickupCode, setPickupCode] = useState("");
  const [person, setPerson] = useState("");
  const scanRef = useRef<HTMLInputElement>(null);
  const t = `package-${pkg.number}`;

  const run = (intent: string, fn: (key: string) => Promise<{ ok: true; data?: unknown } | { ok: false; error: string }>, success: string | ((data: unknown) => string)) =>
    start(async () => {
      const r = await fn(keys.get(intent));
      // O servidor respondeu (sucesso ou recusa registrada): a próxima
      // tentativa é uma intenção nova. Só uma falha de rede reaproveita a chave.
      keys.clear(intent);
      if (r.ok) {
        setMessage({ kind: "success", text: typeof success === "string" ? success : success(r.data) });
        router.refresh();
      } else {
        setMessage({ kind: "error", text: r.error });
      }
    });

  const tone =
    pkg.status === "delivered" ? "border-primary/50" : pkg.status === "shipped" || pkg.status === "ready_for_pickup" ? "border-tertiary/50" : "border-outline-variant/30";

  return (
    <section className={`flex min-w-0 flex-col gap-3 rounded-xl border ${tone} bg-surface-container-low p-4`} data-testid={t}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-headline text-title-md text-on-surface">
          Volume {pkg.number} · {METHOD_LABELS[pkg.method]}
        </h3>
        <span className="rounded-full border border-outline-variant/50 px-3 py-1 font-label text-label-md text-on-surface" data-testid={`${t}-status`}>
          {PACKAGE_STATUS_LABELS[pkg.status] ?? pkg.status}
        </span>
      </header>

      {pkg.items.length === 0 ? (
        <p className="font-body text-body-sm text-on-surface-variant">Nenhum item lido ainda.</p>
      ) : (
        <ul className="flex flex-col gap-1" data-testid={`${t}-items`}>
          {pkg.items.map((i) => (
            <li className="flex flex-wrap items-center justify-between gap-2 font-body text-body-md text-on-surface" key={i.lineId}>
              <span className="min-w-0 break-words">
                {i.quantity}× {i.label}
              </span>
              {pkg.status === "picking" ? (
                <button
                  className="font-label text-label-md text-error hover:underline disabled:opacity-60"
                  disabled={pending}
                  onClick={() => run(`remove:${i.lineId}`, (key) => removeItemAction(key, fulfillmentId, pkg.id, i.lineId), "Uma unidade retirada do volume.")}
                  type="button"
                >
                  Tirar 1
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {pkg.status === "picking" ? (
        <>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const value = code.trim();
              if (!value) return;
              setCode("");
              scanRef.current?.focus();
              startScan(async () => {
                const r = await scanAction(crypto.randomUUID(), fulfillmentId, pkg.id, value);
                if (r.ok) {
                  setMessage({ kind: r.data.ok ? "success" : "error", text: r.data.text });
                  if (r.data.ok) router.refresh();
                } else setMessage({ kind: "error", text: r.error });
              });
            }}
          >
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="font-label text-label-md text-on-surface">Ler código (barras ou SKU)</span>
              <input autoComplete="off" className={input} data-testid={`${t}-scan`} inputMode="text" onChange={(e) => setCode(e.target.value)} ref={scanRef} value={code} />
            </label>
            <button className={secondary} data-testid={`${t}-scan-submit`} type="submit">
              Conferir
            </button>
          </form>
          <button
            className={primary}
            data-testid={`${t}-pack`}
            disabled={pending || pkg.items.length === 0}
            onClick={() => run("pack", (key) => packAction(key, fulfillmentId, pkg.id), pkg.method === "pickup" ? "Volume pronto para retirada." : "Volume conferido e fechado.")}
            type="button"
          >
            {pkg.method === "pickup" ? "Fechar e liberar retirada" : "Fechar volume (conferido)"}
          </button>
        </>
      ) : null}

      {pkg.method === "shipping" && pkg.status === "packed" ? (
        <div className="flex flex-col gap-3">
          <form
            className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              run("label", () => labelAction(fulfillmentId, pkg.id, carrier, tracking), "Etiqueta registrada.");
            }}
          >
            <label className="flex min-w-0 flex-col gap-1">
              <span className="font-label text-label-md text-on-surface">Transportadora</span>
              <input className={input} data-testid={`${t}-carrier`} maxLength={60} onChange={(e) => setCarrier(e.target.value)} placeholder="Correios" value={carrier} />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              <span className="font-label text-label-md text-on-surface">Código de rastreio</span>
              <input className={input} data-testid={`${t}-tracking`} maxLength={40} onChange={(e) => setTracking(e.target.value)} value={tracking} />
            </label>
            <button className={secondary} data-testid={`${t}-label`} disabled={pending} type="submit">
              Salvar etiqueta
            </button>
          </form>
          <div className="flex flex-wrap gap-2">
            {pkg.trackingCode ? (
              <Link className={secondary} data-testid={`${t}-print`} href={`/painel/expedicao/etiqueta/${pkg.id}`} target="_blank">
                Imprimir etiqueta
              </Link>
            ) : null}
            <button
              className={primary}
              data-testid={`${t}-ship`}
              disabled={pending || !pkg.trackingCode}
              onClick={() => run("ship", (key) => shipAction(key, fulfillmentId, pkg.id), (d) => ((d as { duplicate: boolean }).duplicate ? "Este volume já tinha sido despachado." : "Volume despachado."))}
              type="button"
            >
              Despachar
            </button>
          </div>
        </div>
      ) : null}

      {pkg.status === "shipped" ? (
        <div className="flex flex-col gap-2">
          <p className="font-body text-body-sm text-on-surface-variant" data-testid={`${t}-tracking-info`}>
            {pkg.carrier} · rastreio {pkg.trackingCode}
          </p>
          <button
            className={secondary}
            data-testid={`${t}-delivered`}
            disabled={pending}
            onClick={() => run("delivered", (key) => deliveredAction(key, fulfillmentId, pkg.id), "Entrega confirmada.")}
            type="button"
          >
            Confirmar entrega
          </button>
        </div>
      ) : null}

      {pkg.status === "ready_for_pickup" ? (
        <form
          className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            run("pickup", (key) => pickupAction(key, fulfillmentId, pkg.id, pickupCode, person), (d) => ((d as { duplicate: boolean }).duplicate ? "Este volume já tinha sido retirado." : "Retirada registrada."));
          }}
        >
          <p className="font-body text-body-sm text-on-surface-variant sm:col-span-3" data-testid={`${t}-pickup-code`}>
            Código de retirada para o cliente: <strong className="font-mono text-on-surface">{pkg.pickupCode}</strong>
            {buyerSeesPickupCode ? <span className="block" data-testid={`${t}-pickup-code-buyer`}>O cliente também vê este código na página do pedido.</span> : null}
          </p>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-label text-label-md text-on-surface">Código informado pelo cliente</span>
            <input className={input} data-testid={`${t}-pickup-input`} inputMode="numeric" maxLength={6} onChange={(e) => setPickupCode(e.target.value)} value={pickupCode} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-label text-label-md text-on-surface">Quem retirou</span>
            <input className={input} data-testid={`${t}-pickup-person`} maxLength={120} onChange={(e) => setPerson(e.target.value)} value={person} />
          </label>
          <button className={primary} data-testid={`${t}-pickup`} disabled={pending} type="submit">
            Entregar ao cliente
          </button>
        </form>
      ) : null}

      {pkg.status === "delivered" ? (
        <p className="font-body text-body-sm text-on-surface-variant">
          {pkg.method === "pickup" ? `Retirado por ${pkg.pickedUpBy ?? "cliente"}.` : `Entregue · ${pkg.carrier ?? ""} ${pkg.trackingCode ?? ""}`}
        </p>
      ) : null}

      <Message testId={`${t}-message`} value={message} />
    </section>
  );
}
