const seededDescriptions = new Map([
  ["Plano completo — todos os recursos da VEXO.", "Plano completo — todos os recursos da Only Seller."],
  ["Recursos de inteligência artificial da VEXO.", "Recursos de inteligência artificial da Only Seller."],
  ["Integração via API pública da VEXO.", "Integração via API pública da Only Seller."],
  ["Atendimento prioritário da equipe VEXO.", "Atendimento prioritário da equipe Only Seller."],
]);

export function displayCatalogDescription(description: string | null): string | null {
  return description === null ? null : (seededDescriptions.get(description) ?? description);
}
