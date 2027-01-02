/**
 * Prazo de entrega em dias úteis com o plural certo, num só lugar
 * (produto, checkout, pedido do comprador e painel).
 */
export function businessDaysLabel(days: number): string {
  return days === 1 ? "1 dia útil" : `${days} dias úteis`;
}

/** "até 1 dia útil" / "até 5 dias úteis". */
export function upToBusinessDays(days: number): string {
  return `até ${businessDaysLabel(days)}`;
}
