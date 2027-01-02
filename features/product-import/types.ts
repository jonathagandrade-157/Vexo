import type { ImportMode, ImportRow, ValidationResult } from "./validate";

export interface PreviewRow {
  line: number;
  status: ImportRow["status"];
  label: string;
  messages: string[];
  warnings: string[];
  action: ImportRow["action"];
}
export type ImportPreviewState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | {
      status: "preview";
      mode: ImportMode;
      fileName: string;
      rows: PreviewRow[];
      counts: ValidationResult["counts"];
      fatal: string | null;
      /** A tabela do histórico ainda não existe (janela de migration): a prévia funciona, gravar não. */
      windowPending: boolean;
    }
  | { status: "applied"; mode: ImportMode; batchId: string; created: number; updated: number; skipped: number; failed: number; failures: { line: number; message: string }[] };

export type ImportUndoState = { status: "error"; message: string } | { status: "undone"; removed: number; restored: number; kept: number };

