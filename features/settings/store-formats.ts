import type { StorefrontTemplate } from "@/features/settings/appearance-schema";

/**
 * JON-222 ordem visual 3 (item 6) — formatos prontos de Aparência:
 * combinações dos modelos com uma cor primária e uma cor secundária pensadas
 * para cada segmento. NÃO são layouts novos: são os mesmos modelos com cores
 * diferentes. Visual 4 (item C): os 3 modelos novos (Mercado, Tecnologia,
 * Beleza) entram nos segmentos em que fazem sentido — 64 formatos, nenhum
 * segmento repete modelo e nenhuma combinação de modelo e cores se repete. Escolher um formato só preenche modelo e cores
 * no editor (prévia real) e, depois de confirmado, salva pela mesma ação de
 * Aparência, com a mesma permissão. Loja que não escolhe nada não muda.
 *
 * Onde a cor secundária aparece na loja (visual 4): Commerce, tom no degradê
 * do destaque sem banner; Mercado, fundo leve do topo; Tecnologia, barra
 * abaixo do topo; Beleza, fundo do topo, atalhos de coleção e capa sem foto;
 * Premium, Minimal, Editorial e Fashion, faixa decorativa na base do
 * destaque, só quando a loja escolheu a cor (sem ela, transparente: a página
 * fica como era). Nenhum texto fica sobre a cor pura.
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
  { id: "linho", name: "Linho", segment: "Moda", template: "beleza", primaryColor: "#6B4A2E", secondaryColor: "#EFE4D8" },
  // Calçados
  { id: "pista", name: "Pista", segment: "Calçados", template: "fashion", primaryColor: "#D7FF3E", secondaryColor: "#23262B" },
  { id: "sola", name: "Sola", segment: "Calçados", template: "commerce", primaryColor: "#0B57C2", secondaryColor: "#DCE9FB" },
  { id: "couro", name: "Couro", segment: "Calçados", template: "premium", primaryColor: "#5B3A24", secondaryColor: "#EADBCB" },
  { id: "calcada", name: "Calçada", segment: "Calçados", template: "minimal", primaryColor: "#111827", secondaryColor: "#E5E7EB" },
  { id: "trilha", name: "Trilha", segment: "Calçados", template: "editorial", primaryColor: "#2F5D34", secondaryColor: "#E0E8D8" },
  { id: "corrida", name: "Corrida", segment: "Calçados", template: "tecnologia", primaryColor: "#B02A2A", secondaryColor: "#F9E0E0" },
  // Beleza
  { id: "petala", name: "Pétala", segment: "Beleza", template: "minimal", primaryColor: "#A62B5B", secondaryColor: "#FBE3EA" },
  { id: "botica", name: "Botica", segment: "Beleza", template: "editorial", primaryColor: "#3F5B3A", secondaryColor: "#E6EBDD" },
  { id: "brilho", name: "Brilho", segment: "Beleza", template: "fashion", primaryColor: "#F0A3C0", secondaryColor: "#2B1A24" },
  { id: "essencia", name: "Essência", segment: "Beleza", template: "premium", primaryColor: "#4A2C5E", secondaryColor: "#E9DDF0" },
  { id: "balcao", name: "Balcão", segment: "Beleza", template: "commerce", primaryColor: "#B3372B", secondaryColor: "#FDE7E2" },
  { id: "rose", name: "Rosé", segment: "Beleza", template: "beleza", primaryColor: "#9B2F52", secondaryColor: "#F8DDE6" },
  // Eletrônicos
  { id: "circuito", name: "Circuito", segment: "Eletrônicos", template: "commerce", primaryColor: "#1246C8", secondaryColor: "#DFE8FF" },
  { id: "neon", name: "Neon", segment: "Eletrônicos", template: "fashion", primaryColor: "#3DE0FF", secondaryColor: "#1B2430" },
  { id: "bancada", name: "Bancada", segment: "Eletrônicos", template: "minimal", primaryColor: "#1F2937", secondaryColor: "#E6E9EE" },
  { id: "titanio", name: "Titânio", segment: "Eletrônicos", template: "premium", primaryColor: "#374151", secondaryColor: "#D1D5DB" },
  { id: "manual", name: "Manual", segment: "Eletrônicos", template: "editorial", primaryColor: "#0F5E63", secondaryColor: "#DBECEC" },
  { id: "chip", name: "Chip", segment: "Eletrônicos", template: "tecnologia", primaryColor: "#0B4FA8", secondaryColor: "#DCE8F8" },
  // Casa
  { id: "ceramica", name: "Cerâmica", segment: "Casa", template: "editorial", primaryColor: "#9A4522", secondaryColor: "#F1DDCF" },
  { id: "sala-clara", name: "Sala Clara", segment: "Casa", template: "minimal", primaryColor: "#4B5A43", secondaryColor: "#E4E9DF" },
  { id: "casarao", name: "Casarão", segment: "Casa", template: "premium", primaryColor: "#3B2F2A", secondaryColor: "#DCCFC2" },
  { id: "utilar", name: "Utilar", segment: "Casa", template: "commerce", primaryColor: "#A84300", secondaryColor: "#FFE8D6" },
  { id: "noturna", name: "Noturna", segment: "Casa", template: "fashion", primaryColor: "#E8B45A", secondaryColor: "#2A2520" },
  { id: "bazar", name: "Bazar", segment: "Casa", template: "mercado", primaryColor: "#9C3D10", secondaryColor: "#FDE9DC" },
  { id: "casa-conectada", name: "Casa Conectada", segment: "Casa", template: "tecnologia", primaryColor: "#0F5F57", secondaryColor: "#D8EEEB" },
  // Acessórios
  { id: "joia", name: "Joia", segment: "Acessórios", template: "premium", primaryColor: "#6B4E16", secondaryColor: "#EFE3C6" },
  { id: "fecho", name: "Fecho", segment: "Acessórios", template: "minimal", primaryColor: "#2B2B2B", secondaryColor: "#EAEAEA" },
  { id: "cor-viva", name: "Cor Viva", segment: "Acessórios", template: "commerce", primaryColor: "#7A1FA2", secondaryColor: "#F1E0F7" },
  { id: "revista", name: "Revista", segment: "Acessórios", template: "editorial", primaryColor: "#8C1C34", secondaryColor: "#F3DCE1" },
  { id: "meia-noite", name: "Meia-noite", segment: "Acessórios", template: "fashion", primaryColor: "#C9A7FF", secondaryColor: "#241F33" },
  { id: "relogio", name: "Relógio", segment: "Acessórios", template: "tecnologia", primaryColor: "#23364D", secondaryColor: "#DFE6EE" },
  { id: "perola", name: "Pérola", segment: "Acessórios", template: "beleza", primaryColor: "#5E3B6E", secondaryColor: "#EEE2F3" },
  // Alimentos
  { id: "emporio", name: "Empório", segment: "Alimentos", template: "editorial", primaryColor: "#7B2D1E", secondaryColor: "#F4E1D2" },
  { id: "feira", name: "Feira", segment: "Alimentos", template: "commerce", primaryColor: "#1E7A34", secondaryColor: "#E0F3E3" },
  { id: "despensa", name: "Despensa", segment: "Alimentos", template: "minimal", primaryColor: "#5A4A1F", secondaryColor: "#EFE9D5" },
  { id: "adega", name: "Adega", segment: "Alimentos", template: "premium", primaryColor: "#5A1630", secondaryColor: "#EAD6DC" },
  { id: "torra", name: "Torra", segment: "Alimentos", template: "fashion", primaryColor: "#E59A4C", secondaryColor: "#2B2019" },
  { id: "hortifruti", name: "Hortifrúti", segment: "Alimentos", template: "mercado", primaryColor: "#1D6B2C", secondaryColor: "#E3F2E1" },
  // Infantil
  { id: "recreio", name: "Recreio", segment: "Infantil", template: "commerce", primaryColor: "#0A6AA6", secondaryColor: "#DDF0FB" },
  { id: "cantiga", name: "Cantiga", segment: "Infantil", template: "minimal", primaryColor: "#4F6D8F", secondaryColor: "#E4ECF4" },
  { id: "historinha", name: "Historinha", segment: "Infantil", template: "editorial", primaryColor: "#8A4B9C", secondaryColor: "#F0E2F4" },
  { id: "enxoval", name: "Enxoval", segment: "Infantil", template: "premium", primaryColor: "#6A5B4B", secondaryColor: "#EFE7DD" },
  { id: "gibi", name: "Gibi", segment: "Infantil", template: "fashion", primaryColor: "#FFD23F", secondaryColor: "#2A2547" },
  { id: "brinquedoteca", name: "Brinquedoteca", segment: "Infantil", template: "mercado", primaryColor: "#5B2D90", secondaryColor: "#ECE2F8" },
  { id: "ninar", name: "Ninar", segment: "Infantil", template: "beleza", primaryColor: "#3F5E8C", secondaryColor: "#E2EAF5" },
  // Pets
  { id: "patinha", name: "Patinha", segment: "Pets", template: "commerce", primaryColor: "#B34700", secondaryColor: "#FFE9D9" },
  { id: "quintal", name: "Quintal", segment: "Pets", template: "editorial", primaryColor: "#3D6B2E", secondaryColor: "#E3EEDC" },
  { id: "focinho", name: "Focinho", segment: "Pets", template: "minimal", primaryColor: "#34495E", secondaryColor: "#E3E9EE" },
  { id: "pedigree", name: "Pedigree", segment: "Pets", template: "premium", primaryColor: "#3E3426", secondaryColor: "#E6DCCB" },
  { id: "aventura", name: "Aventura", segment: "Pets", template: "fashion", primaryColor: "#7BE08A", secondaryColor: "#1C2A22" },
  { id: "petshop", name: "Petshop", segment: "Pets", template: "mercado", primaryColor: "#0E5A8A", secondaryColor: "#DDEFFA" },
  { id: "banho-e-tosa", name: "Banho e Tosa", segment: "Pets", template: "beleza", primaryColor: "#2E6B5E", secondaryColor: "#DDEFEA" },
  // Papelaria e presentes
  { id: "caderneta", name: "Caderneta", segment: "Papelaria e presentes", template: "minimal", primaryColor: "#274C77", secondaryColor: "#E1EAF3" },
  { id: "carimbo", name: "Carimbo", segment: "Papelaria e presentes", template: "editorial", primaryColor: "#A32A2A", secondaryColor: "#F6E0DD" },
  { id: "laco", name: "Laço", segment: "Papelaria e presentes", template: "premium", primaryColor: "#7A2948", secondaryColor: "#F0DCE4" },
  { id: "estojo", name: "Estojo", segment: "Papelaria e presentes", template: "commerce", primaryColor: "#006D77", secondaryColor: "#D9F0F1" },
  { id: "giz", name: "Giz", segment: "Papelaria e presentes", template: "fashion", primaryColor: "#FFB3C7", secondaryColor: "#2C2C34" },
  { id: "atacado", name: "Atacado", segment: "Papelaria e presentes", template: "mercado", primaryColor: "#8A1F3D", secondaryColor: "#F8DFE6" },
];

export function storeFormatsBySegment(segment: StoreFormatSegment | null): readonly StoreFormat[] {
  return segment ? STORE_FORMATS.filter((format) => format.segment === segment) : STORE_FORMATS;
}
