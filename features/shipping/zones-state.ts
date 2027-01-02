/** F-1a — estado devolvido pelas ações de salvar zonas (painel do lojista e ficha do master). Fora de arquivo "use server" de propósito. */
export interface ZonesActionState {
  status: "idle" | "success" | "error";
  message?: string;
  /** Problemas por zona (posição na lista) ou da lista toda (`zoneIndex: null`). */
  issues?: { zoneIndex: number | null; message: string }[];
  /** Zonas como ficaram gravadas (com os ids novos), para o editor seguir editando sem duplicar. */
  saved?: import("./zones-draft").DraftZone[];
}

export const initialZonesActionState: ZonesActionState = { status: "idle" };
