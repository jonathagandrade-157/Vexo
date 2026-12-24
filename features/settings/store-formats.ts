import type { StorefrontTemplate } from "@/features/settings/appearance-schema";

/**
 * JON-222 ordem visual 3 (item 6) — formatos prontos de Aparência: 50
 * combinações dos 5 modelos já existentes com uma cor primária e uma cor
 * secundária pensadas para cada segmento. NÃO são 50 layouts: são os mesmos 5
 * modelos com cores diferentes. Escolher um formato só preenche modelo e cores
 * no editor (prévia real) e, depois de confirmado, salva pela mesma ação de
 * Aparência, com a mesma permissão. Loja que não escolhe nada não muda.
 *
 * Onde a cor secundária aparece hoje na loja: só no hero do commerce sem
 * banner (um tom leve no degradê). Nos outros 4 modelos ela é salva mas não
 * aparece — nenhum efeito novo foi criado para ela.
 *
 * Contraste (tests/unit/store-formats.test.ts): a primária passa 4,5:1 contra
 * o texto do botão e contra os fundos do tema do modelo.
 */
export const STORE_FORMAT_SEGMENTS = ["Moda", "Calçados", "Beleza", "Eletrônicos", "Casa", "Acessórios", "Alimentos", "Infantil", "Pets", "Papelaria e presentes"] as const;
export type StoreFormatSegment = (typeof STORE_FORMAT_SEGMENTS)[number];

export interface StoreFormat {
  id: string;
  name: string;
  segment: StoreFormatSegment;
  template: StorefrontTemplate;
  primaryColor: string;
  secondaryColor: string;
}

export const STORE_FORMATS: readonly StoreFormat[] = [
  // Moda
  { id: "atelie", name: "Ateliê", segment: "Moda", template: "editorial", primaryColor: "#7A3E2B", secondaryColor: "#E9D8C8" },
  { id: "passarela", name: "Passarela", segment: "Moda", template: "fashion", primaryColor: "#FF5A36", secondaryColor: "#2A2A2A" },
  { id: "algodao", name: "Algodão", segment: "Moda", template: "minimal", primaryColor: "#2F4A3C", secondaryColor: "#DDE5DC" },
  { id: "alfaiate", name: "Alfaiate", segment: "Moda", template: "premium", primaryColor: "#1F2A44", secondaryColor: "#D9C7A1" },
  { id: "vitrine-cheia", name: "Vitrine Cheia", segment: "Moda", template: "commerce", primaryColor: "#B4235A", secondaryColor: "#FCE4EC" },
  // Calçados
  { id: "pista", name: "Pista", segment: "Calçados", template: "fashion", primaryColor: "#D7FF3E", secondaryColor: "#23262B" },
  { id: "sola", name: "Sola", segment: "Calçados", template: "commerce", primaryColor: "#0B57C2", secondaryColor: "#DCE9FB" },
  { id: "couro", name: "Couro", segment: "Calçados", template: "premium", primaryColor: "#5B3A24", secondaryColor: "#EADBCB" },
  { id: "calcada", name: "Calçada", segment: "Calçados", template: "minimal", primaryColor: "#111827", secondaryColor: "#E5E7EB" },
  { id: "trilha", name: "Trilha", segment: "Calçados", template: "editorial", primaryColor: "#2F5D34", secondaryColor: "#E0E8D8" },
  // Beleza
  { id: "petala", name: "Pétala", segment: "Beleza", template: "minimal", primaryColor: "#A62B5B", secondaryColor: "#FBE3EA" },
  { id: "botica", name: "Botica", segment: "Beleza", template: "editorial", primaryColor: "#3F5B3A", secondaryColor: "#E6EBDD" },
  { id: "brilho", name: "Brilho", segment: "Beleza", template: "fashion", primaryColor: "#F0A3C0", secondaryColor: "#2B1A24" },
  { id: "essencia", name: "Essência", segment: "Beleza", template: "premium", primaryColor: "#4A2C5E", secondaryColor: "#E9DDF0" },
  { id: "balcao", name: "Balcão", segment: "Beleza", template: "commerce", primaryColor: "#B3372B", secondaryColor: "#FDE7E2" },
  // Eletrônicos
  { id: "circuito", name: "Circuito", segment: "Eletrônicos", template: "commerce", primaryColor: "#1246C8", secondaryColor: "#DFE8FF" },
  { id: "neon", name: "Neon", segment: "Eletrônicos", template: "fashion", primaryColor: "#3DE0FF", secondaryColor: "#1B2430" },
  { id: "bancada", name: "Bancada", segment: "Eletrônicos", template: "minimal", primaryColor: "#1F2937", secondaryColor: "#E6E9EE" },
  { id: "titanio", name: "Titânio", segment: "Eletrônicos", template: "premium", primaryColor: "#374151", secondaryColor: "#D1D5DB" },
  { id: "manual", name: "Manual", segment: "Eletrônicos", template: "editorial", primaryColor: "#0F5E63", secondaryColor: "#DBECEC" },
  // Casa
  { id: "ceramica", name: "Cerâmica", segment: "Casa", template: "editorial", primaryColor: "#9A4522", secondaryColor: "#F1DDCF" },
  { id: "sala-clara", name: "Sala Clara", segment: "Casa", template: "minimal", primaryColor: "#4B5A43", secondaryColor: "#E4E9DF" },
  { id: "casarao", name: "Casarão", segment: "Casa", template: "premium", primaryColor: "#3B2F2A", secondaryColor: "#DCCFC2" },
  { id: "utilar", name: "Utilar", segment: "Casa", template: "commerce", primaryColor: "#A84300", secondaryColor: "#FFE8D6" },
  { id: "noturna", name: "Noturna", segment: "Casa", template: "fashion", primaryColor: "#E8B45A", secondaryColor: "#2A2520" },
  // Acessórios
  { id: "joia", name: "Joia", segment: "Acessórios", template: "premium", primaryColor: "#6B4E16", secondaryColor: "#EFE3C6" },
  { id: "fecho", name: "Fecho", segment: "Acessórios", template: "minimal", primaryColor: "#2B2B2B", secondaryColor: "#EAEAEA" },
  { id: "cor-viva", name: "Cor Viva", segment: "Acessórios", template: "commerce", primaryColor: "#7A1FA2", secondaryColor: "#F1E0F7" },
  { id: "revista", name: "Revista", segment: "Acessórios", template: "editorial", primaryColor: "#8C1C34", secondaryColor: "#F3DCE1" },
  { id: "meia-noite", name: "Meia-noite", segment: "Acessórios", template: "fashion", primaryColor: "#C9A7FF", secondaryColor: "#241F33" },
  // Alimentos
  { id: "emporio", name: "Empório", segment: "Alimentos", template: "editorial", primaryColor: "#7B2D1E", secondaryColor: "#F4E1D2" },
  { id: "feira", name: "Feira", segment: "Alimentos", template: "commerce", primaryColor: "#1E7A34", secondaryColor: "#E0F3E3" },
  { id: "despensa", name: "Despensa", segment: "Alimentos", template: "minimal", primaryColor: "#5A4A1F", secondaryColor: "#EFE9D5" },
  { id: "adega", name: "Adega", segment: "Alimentos", template: "premium", primaryColor: "#5A1630", secondaryColor: "#EAD6DC" },
  { id: "torra", name: "Torra", segment: "Alimentos", template: "fashion", primaryColor: "#E59A4C", secondaryColor: "#2B2019" },
  // Infantil
  { id: "recreio", name: "Recreio", segment: "Infantil", template: "commerce", primaryColor: "#0A6AA6", secondaryColor: "#DDF0FB" },
  { id: "cantiga", name: "Cantiga", segment: "Infantil", template: "minimal", primaryColor: "#4F6D8F", secondaryColor: "#E4ECF4" },
  { id: "historinha", name: "Historinha", segment: "Infantil", template: "editorial", primaryColor: "#8A4B9C", secondaryColor: "#F0E2F4" },
  { id: "enxoval", name: "Enxoval", segment: "Infantil", template: "premium", primaryColor: "#6A5B4B", secondaryColor: "#EFE7DD" },
  { id: "gibi", name: "Gibi", segment: "Infantil", template: "fashion", primaryColor: "#FFD23F", secondaryColor: "#2A2547" },
  // Pets
  { id: "patinha", name: "Patinha", segment: "Pets", template: "commerce", primaryColor: "#B34700", secondaryColor: "#FFE9D9" },
  { id: "quintal", name: "Quintal", segment: "Pets", template: "editorial", primaryColor: "#3D6B2E", secondaryColor: "#E3EEDC" },
  { id: "focinho", name: "Focinho", segment: "Pets", template: "minimal", primaryColor: "#34495E", secondaryColor: "#E3E9EE" },
  { id: "pedigree", name: "Pedigree", segment: "Pets", template: "premium", primaryColor: "#3E3426", secondaryColor: "#E6DCCB" },
  { id: "aventura", name: "Aventura", segment: "Pets", template: "fashion", primaryColor: "#7BE08A", secondaryColor: "#1C2A22" },
  // Papelaria e presentes
  { id: "caderneta", name: "Caderneta", segment: "Papelaria e presentes", template: "minimal", primaryColor: "#274C77", secondaryColor: "#E1EAF3" },
  { id: "carimbo", name: "Carimbo", segment: "Papelaria e presentes", template: "editorial", primaryColor: "#A32A2A", secondaryColor: "#F6E0DD" },
  { id: "laco", name: "Laço", segment: "Papelaria e presentes", template: "premium", primaryColor: "#7A2948", secondaryColor: "#F0DCE4" },
  { id: "estojo", name: "Estojo", segment: "Papelaria e presentes", template: "commerce", primaryColor: "#006D77", secondaryColor: "#D9F0F1" },
  { id: "giz", name: "Giz", segment: "Papelaria e presentes", template: "fashion", primaryColor: "#FFB3C7", secondaryColor: "#2C2C34" },
];

export function storeFormatsBySegment(segment: StoreFormatSegment | null): readonly StoreFormat[] {
  return segment ? STORE_FORMATS.filter((format) => format.segment === segment) : STORE_FORMATS;
}
