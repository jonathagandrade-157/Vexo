import type { DraftSchedule } from "./schedule-draft";

/** F-1b — estado devolvido pelas ações de salvar o agendamento (painel do lojista e ficha do master). Fora de arquivo "use server" de propósito. */
export interface ScheduleActionState {
  status: "idle" | "success" | "error";
  message?: string;
  issues?: { slotIndex: number | null; message: string }[];
  /** Configuração como ficou gravada, para o editor seguir editando. */
  saved?: DraftSchedule;
}

export const initialScheduleActionState: ScheduleActionState = { status: "idle" };

/** F-1b — estado das ações da plataforma (tetos e padrões). */
export interface PlatformLimitsActionState {
  status: "idle" | "success" | "error";
  message?: string;
}

export const initialPlatformLimitsActionState: PlatformLimitsActionState = { status: "idle" };
