import type { DistanceIssue, DraftDistance } from "./distance-draft";

/** F-1d — estado devolvido pelas ações de salvar o preço por distância (painel do lojista e ficha do MASTER). Fora de arquivo "use server" de propósito. */
export interface DistanceActionState {
  status: "idle" | "success" | "error";
  message?: string;
  issues?: DistanceIssue[];
  /** Configuração como ficou gravada, para o editor seguir editando. */
  saved?: DraftDistance;
}

export const initialDistanceActionState: DistanceActionState = { status: "idle" };

/** F-1d — estado da ação dos tetos da plataforma. */
export interface DistanceLimitsActionState {
  status: "idle" | "success" | "error";
  message?: string;
}

export const initialDistanceLimitsActionState: DistanceLimitsActionState = { status: "idle" };
