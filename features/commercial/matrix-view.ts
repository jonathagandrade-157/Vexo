/** Textos da matriz plano × recurso: puros, para o diálogo de confirmação e para os testes. */

export function affectedStoresText(stores: number): string {
  if (stores <= 0) return "Nenhuma loja usa este plano hoje.";
  return stores === 1 ? "Isto afeta 1 loja deste plano." : `Isto afeta ${stores} lojas deste plano.`;
}

export interface ToggleCopyInput {
  planName: string;
  featureName: string;
  enable: boolean;
  stores: number;
}

/** O que o diálogo diz antes de gravar: a ação, o plano e quantas lojas sentem a mudança. */
export function toggleConfirmCopy({ planName, featureName, enable, stores }: ToggleCopyInput) {
  return {
    title: enable ? `Liberar "${featureName}" no plano ${planName}?` : `Retirar "${featureName}" do plano ${planName}?`,
    description: `${affectedStoresText(stores)} ${
      enable ? "Elas passam a ter o recurso assim que você confirmar." : "Elas perdem o recurso assim que você confirmar; os dados que já existem não são apagados."
    } A mudança fica registrada na auditoria.`,
    confirmLabel: enable ? "Liberar" : "Retirar",
  };
}

export const FEATURE_CATEGORY_LABELS: Record<string, string> = {
  catalog: "Catálogo",
  payments: "Pagamentos",
  customization: "Personalização",
  analytics: "Análises",
  marketing: "Marketing",
  reports: "Relatórios",
  shipping: "Frete e entrega",
  ai: "Inteligência artificial",
  api: "API",
  domain: "Domínio",
  support: "Suporte",
  appearance: "Aparência",
  sales: "Vendas",
  finance: "Financeiro",
};

export function categoryLabel(category: string | null): string {
  if (!category) return "Outros";
  return FEATURE_CATEGORY_LABELS[category] ?? category;
}
