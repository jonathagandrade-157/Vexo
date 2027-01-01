"use client";

import Link from "next/link";
import { useState, useTransition, type FormEvent } from "react";

import { undoImportAction } from "@/features/product-import/actions";
import { errorReportCsv, TEMPLATE_FILE_NAME, templateCsv } from "@/features/product-import/report";
import type { ImportPreviewState, ImportUndoState } from "@/features/product-import/types";
import type { ImportMode } from "@/features/product-import/validate";

const MODES: { id: ImportMode; title: string; help: string }[] = [
  { id: "products", title: "Produtos novos", help: "Cria produtos. Eles entram inativos, para você revisar antes de vender." },
  { id: "stock", title: "Só estoque", help: "Atualiza o estoque de produtos que já existem, pelo SKU ou código de barras." },
];
const STATUS_TEXT = { ok: "Vai entrar", skip: "Pulada", error: "Com erro" } as const;
const STATUS_STYLE = { ok: "text-primary", skip: "text-on-surface-variant", error: "text-error" } as const;
const SHOWN_ROWS = 200;

const dataHref = (csv: string) => `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;

export function ImportPanel() {
  const [mode, setMode] = useState<ImportMode>("products");
  const [dirty, setDirty] = useState(true);
  const [state, setState] = useState<ImportPreviewState>({ status: "idle" });
  const [pending, setPending] = useState(false);

  /** O arquivo vai para uma rota própria (até 5 MB; o limite das Server Actions é 1 MB). Prévia e gravação enviam o mesmo arquivo: o servidor valida de novo. */
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const intent = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "apply" ? "gravar" : "previa";
    setDirty(false);
    setPending(true);
    try {
      const response = await fetch(`/painel/produtos/importar/${intent}`, { method: "POST", body: new FormData(event.currentTarget) });
      setState((await response.json()) as ImportPreviewState);
    } catch {
      setState({ status: "error", message: "Não foi possível enviar o arquivo. Verifique a conexão e tente de novo." });
    } finally {
      setPending(false);
    }
  }

  const [undo, setUndo] = useState<ImportUndoState | null>(null);
  const [undoing, startUndo] = useTransition();
  const preview = state.status === "preview" && !dirty ? state : null;
  const readyRows = preview ? preview.counts.ok : 0;

  return (
    <div className="flex flex-col gap-6" data-testid="import-panel">
      <form className="flex flex-col gap-5 rounded-xl border border-line bg-raised p-5" data-testid="import-form" onSubmit={send}>
        <fieldset className="flex flex-col gap-3">
          <legend className="font-label text-label-md text-on-surface">O que você quer importar?</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {MODES.map((option) => (
              <label className="flex cursor-pointer gap-3 rounded-lg border border-line bg-surface p-3 has-[:checked]:border-accent" key={option.id}>
                <input
                  checked={mode === option.id}
                  className="mt-1 accent-[rgb(var(--color-accent))]"
                  data-testid={`import-mode-${option.id}`}
                  name="mode"
                  onChange={() => { setMode(option.id); setDirty(true); }}
                  type="radio"
                  value={option.id}
                />
                <span className="flex flex-col gap-0.5">
                  <span className="font-label text-label-md text-on-surface">{option.title}</span>
                  <span className="font-body text-body-sm text-on-surface-variant">{option.help}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex flex-col gap-2">
          <label className="font-label text-label-md text-on-surface" htmlFor="import-file">Arquivo (.csv ou .xlsx, até 5 MB)</label>
          <input
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="block w-full rounded-lg border border-line bg-surface p-2 font-body text-body-sm text-on-surface file:mr-3 file:rounded-button file:border-0 file:bg-raised file:px-3 file:py-1.5 file:font-label file:text-label-md"
            data-testid="import-file"
            id="import-file"
            name="file"
            onChange={() => setDirty(true)}
            required
            type="file"
          />
          <a
            className="w-fit font-body text-body-sm font-semibold text-primary underline"
            data-testid="import-template"
            download={TEMPLATE_FILE_NAME[mode]}
            href={dataHref(templateCsv(mode))}
          >
            Baixar modelo de planilha ({mode === "products" ? "produtos" : "estoque"})
          </a>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            className="os-press rounded-button bg-accent px-5 py-2.5 font-label text-label-md text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-60"
            data-testid="import-preview"
            disabled={pending}
            name="intent"
            type="submit"
            value="preview"
          >
            {pending ? "Lendo o arquivo…" : "Ver prévia"}
          </button>
          {preview && !preview.fatal && readyRows > 0 ? (
            <button
              className="os-press rounded-button border border-accent px-5 py-2.5 font-label text-label-md text-accent transition-colors hover:bg-accent-soft disabled:opacity-60"
              data-testid="import-apply"
              disabled={pending || preview.windowPending}
              name="intent"
              type="submit"
              value="apply"
            >
              {mode === "products" ? `Importar ${readyRows} ${readyRows === 1 ? "produto" : "produtos"}` : `Atualizar estoque de ${readyRows} ${readyRows === 1 ? "produto" : "produtos"}`}
            </button>
          ) : null}
        </div>
        {preview?.windowPending ? (
          <p className="font-body text-body-sm text-on-surface-variant" data-testid="import-window-pending" role="status">
            A prévia já funciona. Gravar a importação fica disponível depois da janela de manutenção.
          </p>
        ) : null}
      </form>

      <div aria-live="polite">
        {state.status === "error" ? (
          <p className="rounded-lg border border-error/40 bg-error-container/10 px-4 py-3 font-body text-body-sm text-error" data-testid="import-error" role="alert">{state.message}</p>
        ) : null}

        {preview ? <PreviewTable preview={preview} /> : null}

        {state.status === "applied" ? (
          <section className="flex flex-col gap-3 rounded-xl border border-line bg-raised p-5" data-testid="import-result">
            <h2 className="font-headline text-headline-sm text-on-surface">Importação concluída</h2>
            <p className="font-body text-body-md text-on-surface">
              {state.mode === "products"
                ? `${state.created} ${state.created === 1 ? "produto criado" : "produtos criados"}, todos inativos: revise e ative quando estiverem prontos.`
                : `Estoque atualizado em ${state.updated} ${state.updated === 1 ? "produto" : "produtos"}.`}
              {state.skipped + state.failed > 0 ? ` ${state.skipped} puladas e ${state.failed} com erro ficaram de fora.` : ""}
            </p>
            {state.failures.length > 0 ? (
              <ul className="list-disc pl-5 font-body text-body-sm text-error" data-testid="import-failures">
                {state.failures.map((f) => <li key={`${f.line}-${f.message}`}>Linha {f.line}: {f.message}</li>)}
              </ul>
            ) : null}
            <div className="flex flex-wrap gap-3">
              <Link className="rounded-button bg-accent px-5 py-2.5 font-label text-label-md text-on-accent" href="/painel/produtos">Ver produtos</Link>
              <button
                className="os-press rounded-button border border-line px-5 py-2.5 font-label text-label-md text-on-surface disabled:opacity-60"
                data-testid="import-undo"
                disabled={undoing || undo?.status === "undone"}
                onClick={() => startUndo(async () => setUndo(await undoImportAction(state.batchId)))}
                type="button"
              >
                Desfazer esta importação
              </button>
            </div>
            {undo?.status === "undone" ? (
              <p className="font-body text-body-sm text-on-surface" data-testid="import-undone" role="status">
                Importação desfeita: {undo.removed} removidos, {undo.restored} estoques restaurados{undo.kept > 0 ? `, ${undo.kept} mantidos porque já mudaram` : ""}.
              </p>
            ) : null}
            {undo?.status === "error" ? <p className="font-body text-body-sm text-error" role="alert">{undo.message}</p> : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}

function PreviewTable({ preview }: { preview: Extract<ImportPreviewState, { status: "preview" }> }) {
  const { counts } = preview;
  const problems = preview.rows.filter((r) => r.status !== "ok");
  const shown = problems.slice(0, SHOWN_ROWS);
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-line bg-raised p-5" data-testid="import-preview-result">
      <h2 className="font-headline text-headline-sm text-on-surface">Prévia: {preview.fileName}</h2>
      {preview.fatal ? (
        <p className="font-body text-body-md text-error" data-testid="import-fatal" role="alert">{preview.fatal}</p>
      ) : (
        <>
          <p className="font-body text-body-md text-on-surface" data-testid="import-counts">
            <strong data-testid="import-count-ok">{counts.ok}</strong> vão entrar · <strong data-testid="import-count-skip">{counts.skip}</strong> puladas · <strong data-testid="import-count-error">{counts.error}</strong> com erro (de {counts.total}). Nada foi gravado ainda.
          </p>
          {problems.length > 0 ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[32rem] text-left font-body text-body-sm" data-testid="import-rows">
                  <thead>
                    <tr className="border-b border-line text-on-surface-variant">
                      <th className="py-2 pr-3 font-label" scope="col">Linha</th>
                      <th className="py-2 pr-3 font-label" scope="col">Produto</th>
                      <th className="py-2 pr-3 font-label" scope="col">Situação</th>
                      <th className="py-2 font-label" scope="col">O que ajustar</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((row) => (
                      <tr className="border-b border-line/60 align-top" data-line={row.line} data-status={row.status} key={row.line}>
                        <td className="py-2 pr-3 text-on-surface">{row.line}</td>
                        <td className="max-w-[14rem] break-words py-2 pr-3 text-on-surface">{row.label}</td>
                        <td className={`py-2 pr-3 font-semibold ${STATUS_STYLE[row.status]}`}>{STATUS_TEXT[row.status]}</td>
                        <td className="py-2 text-on-surface">{row.messages.join(" ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {problems.length > shown.length ? <p className="font-body text-body-sm text-on-surface-variant">Mostrando {shown.length} de {problems.length}. O relatório traz todas.</p> : null}
              <a
                className="w-fit font-body text-body-sm font-semibold text-primary underline"
                data-testid="import-error-report"
                download="relatorio-importacao.csv"
                href={dataHref(errorReportCsv(preview.rows))}
              >
                Baixar relatório das linhas com problema
              </a>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
