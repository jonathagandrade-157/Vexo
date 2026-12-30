/**
 * Prévias do produto para a página inicial (JON-274). São desenhos estáticos feitos com a mesma
 * linguagem do painel e com DADOS FICTÍCIOS (loja, produtos e valores inventados); o texto
 * "Exemplo com dados fictícios" fica sempre visível. Sem imagem externa e sem JavaScript.
 */

const money = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;

const SALE = {
  title: "Pedido 1042 · balcão",
  price: 28990,
  cost: 14200,
  fees: 1280,
  shipping: 2540,
};
const LEFT = SALE.price - SALE.cost - SALE.fees - SALE.shipping;

export function SaleProfitPreview() {
  const rows: Array<[string, string]> = [
    ["Preço de venda", money(SALE.price)],
    ["Custo do produto", `− ${money(SALE.cost)}`],
    ["Taxas", `− ${money(SALE.fees)}`],
    ["Frete pago por você", `− ${money(SALE.shipping)}`],
  ];
  return (
    <figure className="m-0" data-testid="preview-sale-profit">
      <div className="rounded-xl border border-brand-paper-line bg-brand-paper p-5 text-brand-paper-fg sm:p-6">
        <p className="text-sm font-semibold text-brand-paper-muted">{SALE.title}</p>
        <p className="mt-1 text-lg font-bold">Camiseta algodão, tamanho M</p>
        <dl className="mt-5 divide-y divide-brand-paper-line text-sm">
          {rows.map(([label, value]) => (
            <div className="flex items-center justify-between py-2.5" key={label}>
              <dt className="text-brand-paper-muted">{label}</dt>
              <dd className="font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-4 flex items-center justify-between rounded-lg bg-brand-ink px-4 py-3 text-brand-ink-fg">
          <span className="text-sm font-semibold">Nesta venda sobrou</span>
          <span className="text-xl font-bold tabular-nums">{money(LEFT)}</span>
        </div>
      </div>
      <figcaption className="mt-3 text-sm font-medium">Exemplo com dados fictícios</figcaption>
    </figure>
  );
}

const STOCK_ROWS = [
  { name: "Camiseta algodão M", physical: 10, reserved: 2 },
  { name: "Camiseta algodão G", physical: 6, reserved: 0 },
  { name: "Boné lona preto", physical: 3, reserved: 3 },
];

export function StockPreview() {
  return (
    <figure className="m-0" data-testid="preview-stock">
      <div className="rounded-xl border border-brand-ink-line bg-brand-ink-raised p-5 text-brand-ink-fg sm:p-6">
        <p className="text-sm font-semibold text-brand-ink-muted">Estoque · loja Centro</p>
        <table className="mt-4 w-full text-left text-sm">
          <caption className="sr-only">Saldo físico, reservado e disponível de cada produto (exemplo)</caption>
          <thead>
            <tr className="text-brand-ink-muted">
              <th className="py-2 pr-2 font-semibold" scope="col">Produto</th>
              <th className="px-2 py-2 text-right font-semibold" scope="col">Físico</th>
              <th className="px-2 py-2 text-right font-semibold" scope="col">Reservado</th>
              <th className="py-2 pl-2 text-right font-semibold" scope="col">Disponível</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-brand-ink-line">
            {STOCK_ROWS.map((row) => (
              <tr key={row.name}>
                <th className="py-2.5 pr-2 font-semibold" scope="row">{row.name}</th>
                <td className="px-2 py-2.5 text-right tabular-nums">{row.physical}</td>
                <td className="px-2 py-2.5 text-right tabular-nums">{row.reserved}</td>
                <td className="py-2.5 pl-2 text-right font-bold tabular-nums">{row.physical - row.reserved}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption className="mt-3 text-sm font-medium text-brand-ink-muted">Exemplo com dados fictícios</figcaption>
    </figure>
  );
}
